import type { JSONContent } from "@tiptap/core";
import type { MockLanguageModelV4 } from "ai/test";
import { describe, expect, test, vi } from "vitest";
import type { Core } from "../../src/core";
import { changedMinds } from "../../src/renderer/src/changedMinds";
import { appliedFact, changeFact } from "../../src/renderer/src/changeFacts";
import { ownTextRemoved } from "../../src/shared/askedChanges";
import { translate } from "../../src/shared/i18n";
import { mindModelOf } from "../../src/shared/mindModel";
import { pendingProposals } from "../../src/shared/proposals";
import {
  answerRequests,
  askAssistant,
  changesIn,
  lastResult,
  mindCalls,
} from "../helpers/assistant";
import { BETWEEN_KEPT, BETWEEN_KEPT_LINES } from "../helpers/betweenKept";
import { checkReply, isCheckRun } from "../helpers/checks";
import { answerEnded, shownPassages } from "../helpers/citations";
import { createTempDataFolder, startCore } from "../helpers/core";
import { createSourceFolder, waitForProcessing, writeSourceFile } from "../helpers/documents";
import { connectToMind, type MindClient } from "../helpers/mindClient";
import {
  heading,
  note,
  readMind,
  resolveChanges,
  shownWithChanges,
  writeMind,
} from "../helpers/minds";
import {
  judgesNothing,
  type ModelCall,
  promptOf,
  type ScriptedReply,
  scriptedModel,
  scriptedModels,
} from "../helpers/models";
import { buildPdf } from "../helpers/pdf";

/**
 * The assistant changes Minds and makes them (#202), through the core's
 * public interface as the assistant asks: what the User types decides whether
 * the Answer answers, changes a Mind or makes one, and every change arrives
 * in its Mind as Proposals, after a Checkpoint of it. The model's choices are
 * scripted here; real models' are checked by hand and in
 * tests/live/assistantChangesMinds.live.test.ts.
 */

/** A model that calls one Minds' Tool first, then replies with `reply`; edits drop "very" and "really". */
function toolModel(call: { tool: string; input: Record<string, unknown> } | null, reply: string) {
  return scriptedModel(
    (model: ModelCall): ScriptedReply =>
      shortened(model) ??
      (call && model.results.length === 0 ? { calls: [call] } : { text: reply }),
    { generate: judgesNothing },
  );
}

/** Edit with AI's reply, to the request edit_mind makes: the passage with its "very"s and "really"s taken out. */
function shortened({ prompt }: ModelCall): ScriptedReply | null {
  const passage = /<passage>\n([\s\S]*?)\n<\/passage>/.exec(prompt)?.[1];
  return passage === undefined ? null : { text: passage.replace(/\b(?:very|really) /g, "") };
}

async function setUp(model: MockLanguageModelV4) {
  const core = startCore(await createTempDataFolder(), {
    createChatModel: scriptedModels(model).createChatModel,
  });
  await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
  const mind = await core.createMind({ title: "Q3 review" });
  const client = await connectToMind(core, mind.id);
  writeMind(client, [
    heading(2, "Summary"),
    note("The quarter was very good, and sales were really strong."),
  ]);
  await client.settled();
  return { core, mind, client };
}

const ask = askAssistant;

async function checkpointsOf(core: Core, mindId: string) {
  return (await core.listCheckpoints(mindId)).checkpoints;
}

describe("The assistant changes Minds as Proposals", { timeout: 30_000 }, () => {
  // protects=a change request edits the Mind in focus as Proposals, after a Checkpoint, and its card says so; fails_when=the Mind changes outright, no Checkpoint is saved first, or the card doesn't name the Mind; no_claim=how well a real model rewrites.
  test("a change request proposes changes in the Mind in focus, after a Checkpoint", async () => {
    const model = toolModel(
      { tool: "edit_mind", input: { instruction: "Shorten it" } },
      "Shortened the summary in “Q3 review”: dropped two fillers.",
    );
    const { core, mind, client } = await setUp(model);
    expect(await checkpointsOf(core, mind.id)).toHaveLength(0);

    const answer = await ask(core, { text: "Shorten the summary", mindId: mind.id });

    await client.settled();
    expect(shownWithChanges(client)).toEqual([
      "Summary",
      "The quarter was [-very -]good, and sales were [-really -]strong.",
    ]);
    const [checkpoint] = await checkpointsOf(core, mind.id);
    expect(checkpoint?.reason).toBe("accept");
    expect(changesIn(answer)).toEqual([
      {
        mindId: mind.id,
        created: false,
        request: expect.any(String),
        proposals: 2,
        changed: 1,
        sentences: {
          kept: 0,
          takenOut: 0,
          shortened: 1,
          rewritten: 0,
          written: 0,
          named: { takenOut: [], rewritten: [] },
        },
        stretchAt: { firstParagraph: 1, lastParagraph: 1, ofParagraphs: 1, underHeading: true },
        touched: {
          edited: 1,
          added: 0,
          removed: 0,
          titlesAdded: 0,
          titlesRemoved: 0,
          untouched: 1,
        },
      },
    ]);
    expect(mindCalls(answer)[0]?.status).toBe("done");
    expect(answer.text).toBe("Shortened the summary in “Q3 review”: dropped two fillers.");
    expect(lastResult(model)).toMatch(
      /^Changed 2 places in “Q3 review” \(from 11 to 9 words: 0.8 times as long\)/,
    );
  });

  // protects=a rewrite that is no shorter is reported that way to the model, with no keyword reading of the instruction; fails_when=the result says only the same count and lets a reply call it shortened; no_claim=whether the model heeds the result.
  test("a rewrite of the same length is reported as not shorter", async () => {
    const model = scriptedModel(
      (call: ModelCall): ScriptedReply => {
        if (call.prompt.includes("<passage>")) {
          return { text: "The quarter was quite good, and revenue was truly very robust." };
        }
        return call.results.length === 0
          ? {
              calls: [{ tool: "edit_mind", input: { part: "Summary", instruction: "Shorten it" } }],
            }
          : { text: "Shortened the summary." };
      },
      { generate: judgesNothing },
    );
    const { core, mind } = await setUp(model);

    await ask(core, { text: "Shorten the summary", mindId: mind.id });

    // The heading the reply leaves out stays: 12 words after, not the reply's 11.
    expect(lastResult(model)).toContain("from 11 to 12 words, not shorter");
  });

  // protects=edit_mind's rewrite is asked of the Answer's model with thinking off, as its quick calls are: a rewrite as asked needs no reasoning first, and Kimi K2.6 thought for a minute on one (#1635); fails_when=the rewrite goes to the Answer's thinking model; no_claim=how well a real model rewrites without thinking, which the everyday evaluation measures.
  test("edit_mind's rewrite is asked of the Answer's model with thinking off", async () => {
    const answering = toolModel(
      { tool: "edit_mind", input: { instruction: "Shorten it" } },
      "Shortened the summary.",
    );
    const quick = scriptedModel(
      (call: ModelCall): ScriptedReply => shortened(call) ?? { text: "" },
      { generate: judgesNothing },
    );
    const core = startCore(await createTempDataFolder(), {
      createChatModel: (spec) => (spec.thinking === "off" ? quick : answering),
    });
    // A model on a service: Ollama's thinking is its own settings', not the request's.
    const saved = await core.saveChatProvider({
      kind: "anthropic",
      modelId: "claude-haiku-5-5",
      apiKey: "sk-ant-test",
    });
    if (saved.service) await core.allowDataFlow("chat", saved.service.id);
    const mind = await core.createMind({ title: "Q3 review" });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [note("The quarter was very good, and sales were really strong.")]);
    await client.settled();

    await ask(core, { text: "Shorten the summary", mindId: mind.id });

    await client.settled();
    expect(shownWithChanges(client)).toEqual([
      "The quarter was [-very -]good, and sales were [-really -]strong.",
    ]);
    const rewrites = (model: MockLanguageModelV4) =>
      model.doStreamCalls.filter((call) => JSON.stringify(call.prompt).includes("<passage>"));
    expect(rewrites(quick)).toHaveLength(1);
    expect(rewrites(answering)).toHaveLength(0);
  });

  // protects=when the Answer's model can't be asked to skip thinking, edit_mind's rewrite goes to it as it thinks, the edit is still proposed, and the log names the model (#1635); fails_when=the edit fails, or the fallback is silent; no_claim=which models can't skip thinking.
  test("a rewrite whose model can't skip thinking is made as it thinks, and the log says so", async () => {
    const answering = toolModel(
      { tool: "edit_mind", input: { instruction: "Shorten it" } },
      "Shortened the summary.",
    );
    const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const core = startCore(await createTempDataFolder(), {
        createChatModel: (spec) => {
          if (spec.thinking === "off") throw new Error("This model always thinks.");
          return answering;
        },
      });
      const saved = await core.saveChatProvider({
        kind: "anthropic",
        modelId: "claude-haiku-5-5",
        apiKey: "sk-ant-test",
      });
      if (saved.service) await core.allowDataFlow("chat", saved.service.id);
      const mind = await core.createMind({ title: "Q3 review" });
      const client = await connectToMind(core, mind.id);
      writeMind(client, [note("The quarter was very good, and sales were really strong.")]);
      await client.settled();

      await ask(core, { text: "Shorten the summary", mindId: mind.id });

      await client.settled();
      expect(shownWithChanges(client)).toEqual([
        "The quarter was [-very -]good, and sales were [-really -]strong.",
      ]);
      expect(
        answering.doStreamCalls.filter((call) => JSON.stringify(call.prompt).includes("<passage>")),
      ).toHaveLength(1);
      expect(
        warned.mock.calls.some((call) => String(call[0]).includes("anthropic/claude-haiku-5-5")),
      ).toBe(true);
    } finally {
      warned.mockRestore();
    }
  });

  // protects=a Question is answered and changes nothing, though the Minds' Tools are offered; fails_when=the Mind or its Checkpoints change; no_claim=that a real model never edits on a Question.
  test("a Question is answered and changes no Mind", async () => {
    const model = toolModel(null, "The quarter was good.");
    const { core, mind, client } = await setUp(model);
    const before = JSON.stringify(client.blocks.toJSON());

    const answer = await ask(core, { text: "How was the quarter?", mindId: mind.id });

    expect(model.doStreamCalls[0]?.tools?.map((each) => each.name)).toEqual(
      expect.arrayContaining(["read_mind", "edit_mind", "add_to_mind", "create_mind"]),
    );
    expect(answer.text).toBe("The quarter was good.");
    expect(mindCalls(answer)).toEqual([]);
    await client.settled();
    expect(JSON.stringify(client.blocks.toJSON())).toBe(before);
    expect(await checkpointsOf(core, mind.id)).toHaveLength(0);
  });

  // protects=a write request naming another Mind adds to that Mind, not the one in focus; fails_when=the focused Mind changes, or the named one gets no Proposals or Checkpoint; no_claim=none beyond protects.
  test("a write request adds to the Mind it names, under the section it names", async () => {
    const model = toolModel(
      {
        tool: "add_to_mind",
        input: {
          mind: "Project plan",
          // As <mind> shows it, with its Markdown mark.
          after: "## Decisions",
          content: "Ship the beta in May.",
        },
      },
      "Added today's decision to “Project plan”.",
    );
    const { core, mind, client } = await setUp(model);
    const plan = await core.createMind({ title: "Project plan" });
    const planClient = await connectToMind(core, plan.id);
    writeMind(planClient, [
      heading(2, "Decisions"),
      note("Hire a designer."),
      heading(2, "Risks"),
      note("The supplier is late."),
    ]);
    await planClient.settled();

    const answer = await ask(core, {
      text: "Add today's decision to Project plan",
      mindId: mind.id,
    });

    await planClient.settled();
    expect(shownWithChanges(planClient)).toEqual([
      "Decisions",
      "Hire a designer.",
      "+ Ship the beta in May.",
      "Risks",
      "The supplier is late.",
    ]);
    expect(pendingProposals(client.blocks)).toEqual([]);
    expect(await checkpointsOf(core, plan.id)).toHaveLength(1);
    expect(await checkpointsOf(core, mind.id)).toHaveLength(0);
    expect(changesIn(answer)).toEqual([
      {
        mindId: plan.id,
        created: false,
        request: expect.any(String),
        proposals: 1,
        paragraphs: 1,
        // No check follows a write (#3154): its one sentence waits for the User's Check.
        selfCheck: {
          request: expect.any(String),
          blocks: [expect.any(String)],
          checkable: 1,
          cited: 0,
          sent: 0,
          checked: 0,
          failed: 0,
        },
      },
    ]);
  });

  // protects=the claim check is told which part of a Note no change reached, read from the Note itself: a section whose edit was refused while a section beside it changed is named, and one with a changed section nested under it isn't, in English and Chinese (#2769); fails_when=the check reads only that the Note changed, or reads a nested section as another place; no_claim=the judge's verdict (the probes and runs).
  test.each([
    ["Risks", "Outlook", "Outlook", true],
    ["Summary", "Detail", "Detail", false],
    ["风险", "下周计划", "下周计划", true],
  ] as const)(
    "a refused part is named unchanged only beside the part that changed: %s, %s",
    async (refused, other, changedPart, named) => {
      const records: string[] = [];
      const model = scriptedModel(
        (call: ModelCall): ScriptedReply => {
          const edited = shortened(call);
          if (edited) return edited;
          if (call.results.length === 0) {
            return {
              calls: [
                {
                  tool: "edit_mind",
                  input: { part: refused, content: `## ${refused}\n\nNew text.` },
                },
              ],
            };
          }
          if (call.results.length === 1) {
            return {
              calls: [
                { tool: "edit_mind", input: { part: changedPart, instruction: "Shorten it" } },
              ],
            };
          }
          return { text: `The ${refused} section is shorter now.` };
        },
        {
          generate: (call) => {
            if (call.question !== "claimed-changes") return judgesNothing(call);
            records.push(call.prompt);
            return { text: '{"claims":[]}' };
          },
        },
      );
      const core = startCore(await createTempDataFolder(), {
        createChatModel: scriptedModels(model).createChatModel,
      });
      await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
      const mind = await core.createMind({ title: "Q3 review" });
      const client = await connectToMind(core, mind.id);
      writeMind(client, [
        heading(2, refused),
        note("The risk is very high this quarter."),
        heading(refused === "Summary" ? 3 : 2, other),
        note("The outlook is really good for spring."),
      ]);
      await client.settled();

      const answer = await ask(core, { text: "Shorten the sections", mindId: mind.id });

      expect(mindCalls(answer).map((call) => call.status)).toEqual(["failed", "done"]);
      const record = records.at(-1) ?? "";
      expect(record).toContain(`"tool": "edit_mind"`);
      expect(record.includes(`"nothingChangedIn": "${refused}"`)).toBe(named);
    },
  );

  // protects=create_mind asks for the new Note's name in the request's language, named outright: English for an English request, Simplified Chinese for a Chinese one, and Japanese, French or German as the request is written (#2770); fails_when=it asks for "their language" alone, which gave an English request a Chinese name, or tells any other language English; no_claim=the name a real model gives (the pull request's runs).
  test.each([
    ["Write notes on these documents.", "English"],
    ["为这些文档写笔记。", "Simplified Chinese"],
    ["これらの資料についてメモを書いてください。", "Japanese"],
    ["Écris des notes sur les documents pour la réunion de mardi.", "French"],
    [
      "Schreib bitte eine Notiz zu den Dokumenten, die für die Sitzung am Dienstag wichtig sind.",
      "German",
    ],
  ])("a new Note's name is asked for in the request's language: %s", async (text, language) => {
    const model = toolModel(null, "Done.");
    const { core, mind } = await setUp(model);

    await ask(core, { text, mindId: mind.id });

    const create = model.doStreamCalls[0]?.tools?.find((each) => each.name === "create_mind");
    if (create?.type !== "function") throw new Error("create_mind is not a function tool.");
    expect(JSON.stringify(create.inputSchema)).toContain(
      `in ${language}, the language of their request, whatever language the Documents are in.`,
    );
  });

  // protects=a request for a new note makes a Mind in the Search scope's Folder, its draft as Proposals with checked Citations; fails_when=the Mind is made elsewhere, its text is accepted outright, or a Citation isn't checked; no_claim=how a real model drafts.
  test("a request for a new note makes a Mind in the Folder, its draft as changes with checked Citations", async () => {
    const SPRING = "Spring tides happen just after a new moon or a full moon.";
    const model = scriptedModel(
      ({ results }): ScriptedReply => {
        const search = results.find((result) => result.tool === "search_documents");
        if (!search) {
          return { calls: [{ tool: "search_documents", input: { query: "spring tides" } }] };
        }
        if (!results.some((result) => result.tool === "cite")) {
          const [passage] = shownPassages(search.text);
          const record = { marker: 1, passage: passage?.id, pageFrom: 1, pageTo: 1, quote: SPRING };
          return { calls: [{ tool: "cite", input: { citations: [record] } }] };
        }
        if (!results.some((result) => result.tool === "create_mind")) {
          const content = "## Tides\n\nSpring tides come at new and full moon [^1].";
          return { calls: [{ tool: "create_mind", input: { title: "Tide notes", content } }] };
        }
        return { text: "Made “Tide notes” from your Documents." };
      },
      { generate: judgesNothing },
    );
    const { core, mind } = await setUp(model);
    const folder = await core.createLibraryGroup({ name: "Coast", description: "" });
    const sources = await createSourceFolder();
    const pdf = buildPdf([{ lines: ["Spring and neap tides", SPRING] }]);
    const added = await core.addDocuments([await writeSourceFile(sources, "Tides.pdf", pdf)], {
      groupId: folder.id,
    });
    await waitForProcessing(
      core,
      added.documents.map((document) => document.id),
    );

    const answer = await ask(core, {
      text: "Summarise these Documents into a new note",
      mindId: mind.id,
      scope: { folderIds: [folder.id], tagIds: [], documentIds: [] },
    });

    const [change] = changesIn(answer);
    expect(change).toMatchObject({ created: true, proposals: 2 });
    const made = (await core.listMinds()).find((each) => each.id === change?.mindId);
    expect(made).toMatchObject({ title: "Tide notes", folderId: folder.id });
    const madeClient = await connectToMind(core, change?.mindId ?? "");
    expect(shownWithChanges(madeClient)).toEqual([
      "+ Tides",
      "+ Spring tides come at new and full moon ⟨found⟩.",
    ]);
  });

  // protects=a Note the assistant makes goes on with the model its Question was asked with (#2836); fails_when=it has no pick of its own and follows the Answers default; no_claim=which model a User should pick.
  test("a new note made from a conversation goes on with the model it was asked with", async () => {
    const model = toolModel(
      { tool: "create_mind", input: { title: "Tide notes", content: "Tides come twice a day." } },
      "Made “Tide notes”.",
    );
    const { core } = await setUp(model);
    const [ollama] = await core.listChatProviders();
    const other = { providerId: ollama?.id ?? "", modelId: "other-model" };

    const answer = await ask(core, {
      text: "Make a new note on tides",
      mindId: null,
      model: other,
    });

    const [change] = changesIn(answer);
    expect(change).toMatchObject({ created: true });
    expect(mindModelOf((await connectToMind(core, change?.mindId ?? "")).doc)).toEqual(other);
  });

  // protects=a Mind the assistant makes starts with its title as a Heading 1, written with the Mind and not a change to accept, and a draft that begins with a heading of its own gets no second one (#908, the owner's résumé summary); fails_when=the title is missing, waits as a change, or shows twice; no_claim=how a real model titles a page.
  test("a new note starts with its title as a heading, once, whatever the level of a heading the model began with", async () => {
    const pages = [
      { title: "Tide notes", content: "Spring tides come at new moon." },
      { title: "张瑜简历总结", content: "# 张瑜简历总结\n\n教育背景。" },
      { title: "工作经历", content: "## 工作经历\n\n2019 年至今。" },
    ];
    const model = scriptedModel(
      ({ results }): ScriptedReply => {
        const page = pages[results.filter((result) => result.tool === "create_mind").length];
        return page ? { calls: [{ tool: "create_mind", input: page }] } : { text: "Made both." };
      },
      { generate: judgesNothing },
    );
    const { core, mind } = await setUp(model);
    const answer = await ask(core, { text: "Make two notes", mindId: mind.id });

    const [tides, resume, work] = changesIn(answer);
    expect(tides).toMatchObject({ created: true, proposals: 1 });
    const tidesPage = readMind(await connectToMind(core, tides?.mindId ?? ""));
    expect(tidesPage.firstChild?.toJSON()).toEqual({
      type: "heading",
      attrs: expect.objectContaining({ level: 1 }),
      // The title is the assistant's own text, so a later rewrite of the Note's text can keep it (#1898).
      content: [{ type: "text", text: "Tide notes", marks: [{ type: "generated" }] }],
    });
    const resumeClient = await connectToMind(core, resume?.mindId ?? "");
    expect(shownWithChanges(resumeClient)).toEqual(["+ 张瑜简历总结", "+ 教育背景。"]);
    expect(readMind(resumeClient).firstChild?.attrs.level).toBe(1);
    // A heading of any level the model began with is its title: no second one above it.
    const workClient = await connectToMind(core, work?.mindId ?? "");
    expect(shownWithChanges(workClient)).toEqual(["+ 工作经历", "+ 2019 年至今。"]);
  });

  // protects=a Mind the User names that doesn't exist, or no Mind at all, changes nothing and the model is told why; fails_when=another Mind is changed, or the call says it worked; no_claim=how the model words it.
  test("a Mind that isn't there, or none in focus, changes nothing and says why", async () => {
    const named = toolModel(
      { tool: "edit_mind", input: { mind: "Chapter 9", instruction: "Shorten it" } },
      "There is no note called Chapter 9.",
    );
    const { core, mind, client } = await setUp(named);
    const answer = await ask(core, { text: "Shorten Chapter 9", mindId: mind.id });
    expect(mindCalls(answer)[0]?.status).toBe("failed");
    expect(lastResult(named)).toContain("The User has no note called “Chapter 9”.");
    expect(lastResult(named)).toContain("“Q3 review”");
    expect(pendingProposals(client.blocks)).toEqual([]);

    const none = toolModel(
      { tool: "edit_mind", input: { instruction: "Shorten it" } },
      "No Note is open.",
    );
    const other = await setUp(none);
    const unfocused = await ask(other.core, { text: "Shorten the summary" });
    expect(mindCalls(unfocused)[0]?.status).toBe("failed");
    expect(lastResult(none)).toContain("No Note is open beside the assistant");
    expect(pendingProposals(other.client.blocks)).toEqual([]);
    expect(await checkpointsOf(other.core, other.mind.id)).toHaveLength(0);
  });

  // protects=what the User selected is what edit_mind changes when no section is named; fails_when=the rest of the Mind is rewritten too; no_claim=none beyond protects.
  test("with text selected, the change is to the selected paragraphs only", async () => {
    const model = toolModel(
      { tool: "edit_mind", input: { instruction: "Shorten it" } },
      "Shortened the selected paragraph.",
    );
    const { core, mind, client } = await setUp(model);
    writeMind(client, [
      note("Very first, really."),
      note("The quarter was very good, and sales were really strong."),
    ]);
    await client.settled();
    const selected = blockIdAt(client, 1);

    await ask(core, {
      text: "Shorten this",
      mindId: mind.id,
      focus: { selection: "The quarter was very good", blockIds: [selected] },
    });

    await client.settled();
    expect(shownWithChanges(client)).toEqual([
      "Very first, really.",
      "The quarter was [-very -]good, and sales were [-really -]strong.",
    ]);
  });
});

describe("Written again", { timeout: 30_000 }, () => {
  // protects=Regenerate on an Answer that changed Minds takes back what still waits from it first, so nothing is proposed twice and a Mind it made, still empty of the User's words, goes; fails_when=the changes double, or the first new Mind stays beside the second; no_claim=what the User has accepted, which stays.
  test("regenerating takes back its changes still waiting, and the Mind it made", async () => {
    const model = scriptedModel(
      (call): ScriptedReply =>
        shortened(call) ??
        (call.results.length === 0
          ? {
              calls: [
                { tool: "edit_mind", input: { instruction: "Shorten it" } },
                { tool: "create_mind", input: { title: "Notes", content: "One line." } },
              ],
            }
          : { text: "Done." }),
      { generate: judgesNothing },
    );
    const { core, mind, client } = await setUp(model);
    const first = await ask(core, { text: "Shorten it and make notes", mindId: mind.id });
    const made = changesIn(first).find((change) => change.created)?.mindId;
    await client.settled();
    expect(pendingProposals(client.blocks)).toHaveLength(2);

    const result = await core.regenerateConversationAnswer({
      conversationId: first.conversationId,
      answerId: first.id,
    });
    if (!result.asked) throw new Error("Not asked again.");
    await answerEnded(core, result.answerId);

    await client.settled();
    expect(pendingProposals(client.blocks)).toHaveLength(2);
    expect(shownWithChanges(client)).toEqual([
      "Summary",
      "The quarter was [-very -]good, and sales were [-really -]strong.",
    ]);
    const notes = (await core.listMinds()).filter((each) => each.title === "Notes");
    expect(notes).toHaveLength(1);
    expect(notes[0]?.id).not.toBe(made);
  });
});

describe("A Search scope with no Documents", { timeout: 30_000 }, () => {
  // protects=a request to change a Mind in a Folder with no Documents still changes it, and the model is told the scope is empty; fails_when=the canned empty-scope Answer comes instead, or search is offered; no_claim=what a real model says to a Question there.
  test("a Mind in a Folder with no Documents can still be changed, and the model knows the scope is empty", async () => {
    const model = toolModel(
      { tool: "edit_mind", input: { instruction: "Shorten it" } },
      "Shortened the summary.",
    );
    const { core, mind, client } = await setUp(model);
    const folder = await core.createLibraryGroup({ name: "Empty", description: "" });

    const answer = await ask(core, {
      text: "Shorten the summary",
      mindId: mind.id,
      scope: { folderIds: [folder.id], tagIds: [], documentIds: [] },
    });

    expect(answer.text).toBe("Shortened the summary.");
    expect(answer.model).not.toBeNull();
    const [first] = model.doStreamCalls;
    expect(first?.tools?.map((each) => each.name)).not.toContain("search_documents");
    expect(JSON.stringify(first?.prompt)).toContain(
      "holds no Documents, so there is nothing to search",
    );
    await client.settled();
    expect(pendingProposals(client.blocks).length).toBe(2);
  });
});

describe("The Minds' Tools find what the model names", { timeout: 30_000 }, () => {
  // protects=edit_mind with a section's heading changes that section only, to the next heading as high; fails_when=the rest of the Mind is rewritten, or a lower heading ends the section; no_claim=none beyond protects.
  test("a section named by its heading is what changes", async () => {
    const model = toolModel(
      { tool: "edit_mind", input: { part: "risks", instruction: "Shorten it" } },
      "Shortened the risks.",
    );
    const { core, mind, client } = await setUp(model);
    writeMind(client, [
      heading(2, "Summary"),
      note("Sales were really strong."),
      heading(2, "Risks"),
      note("The supplier is very late."),
      heading(3, "Mitigation"),
      note("We are really looking."),
      heading(2, "Next"),
      note("Really soon."),
    ]);
    await client.settled();

    await ask(core, { text: "Shorten the risks", mindId: mind.id });

    await client.settled();
    expect(shownWithChanges(client)).toEqual([
      "Summary",
      "Sales were really strong.",
      "Risks",
      "The supplier is [-very -]late.",
      "Mitigation",
      "We are [-really -]looking.",
      "Next",
      "Really soon.",
    ]);
  });

  // protects=edit_mind with a paragraph's first words changes that paragraph only, even with the whole Mind selected; fails_when=the others are rewritten too; no_claim=that a model names it.
  test("a paragraph named by its first words is all that changes, the whole Mind selected", async () => {
    const model = toolModel(
      {
        tool: "edit_mind",
        input: { part: "Margins were really thin", instruction: "Make it more formal" },
      },
      "Done.",
    );
    const { core, mind, client } = await setUp(model);
    writeMind(client, [
      note("Sales were really strong."),
      note("Margins were really thin in the north."),
      note("Hiring was very slow."),
    ]);
    await client.settled();
    const all = [0, 1, 2].map((index) => blockIdAt(client, index));

    await ask(core, {
      text: "Make the second paragraph more formal",
      mindId: mind.id,
      focus: { selection: "everything", blockIds: all },
    });

    await client.settled();
    expect(shownWithChanges(client)).toEqual([
      "Sales were really strong.",
      "Margins were [-really -]thin in the north.",
      "Hiring was very slow.",
    ]);
  });

  // protects=the model's chosen stretch, never a pattern over the request, decides what changes; fails_when=an ordinal narrows edit_mind after the model chose the whole selection; no_claim=which stretch a real model chooses.
  test.each([
    "Make the second paragraph more formal and leave the others as they are",
    "把第二段改得更正式，其他段落保持不变",
    "Tighten the last paragraph",
  ])("“%s” leaves the stretch to the model", async (text) => {
    const model = toolModel({ tool: "edit_mind", input: { instruction: "Rewrite it" } }, "Done.");
    const { core, mind, client } = await setUp(model);
    const lines = [
      "Sales were really strong.",
      "Margins were really thin in the north.",
      "Hiring was very slow.",
    ];
    writeMind(
      client,
      lines.map((line) => note(line)),
    );
    await client.settled();
    const all = [0, 1, 2].map((index) => blockIdAt(client, index));

    await ask(core, { text, mindId: mind.id, focus: { selection: "everything", blockIds: all } });

    await client.settled();
    const shown = shownWithChanges(client);
    expect(shown).toHaveLength(3);
    for (const line of shown) expect(line).toContain("[-");
  });

  // protects=a request that leaves the named paragraph alone, or reaches past it, isn't narrowed to it; fails_when=only that paragraph is rewritten, the opposite of what was asked; no_claim=what a real model then changes.
  test.each([
    "Shorten everything but the second paragraph",
    "Don't change the second paragraph, shorten the rest",
    "第二段不要改，其他的缩短",
    "Make the whole thing more formal, especially the second paragraph",
  ])("“%s” isn't narrowed to that paragraph", async (text) => {
    const model = toolModel({ tool: "edit_mind", input: { instruction: "Shorten it" } }, "Done.");
    const { core, mind, client } = await setUp(model);
    writeMind(client, [note("Sales were really strong."), note("Margins were really thin.")]);
    await client.settled();

    await ask(core, { text, mindId: mind.id });

    await client.settled();
    expect(shownWithChanges(client)[0]).toBe("Sales were [-really -]strong.");
  });

  // protects=a section named as <mind> shows it, marks and all, is found; fails_when=the call is refused for no such heading; no_claim=none beyond protects.
  test.each(["### [waiting change, adds: Risks]", "## **Risks**"])(
    "a section named “%s” is what changes",
    async (part) => {
      const model = toolModel(
        { tool: "edit_mind", input: { part, instruction: "Shorten it" } },
        "Done.",
      );
      const { core, mind, client } = await setUp(model);
      writeMind(client, [
        heading(2, "Summary"),
        note("Sales were really strong."),
        heading(2, "Risks"),
        note("The supplier is very late."),
      ]);
      await client.settled();

      await ask(core, { text: "Shorten the risks", mindId: mind.id });

      await client.settled();
      expect(shownWithChanges(client)).toEqual([
        "Summary",
        "Sales were really strong.",
        "Risks",
        "The supplier is [-very -]late.",
      ]);
    },
  );

  // protects=a paragraph named by a few Chinese first words is all that changes; fails_when=the call is refused or the other paragraphs change; no_claim=none beyond protects.
  test("a paragraph named by its first Chinese words changes alone", async () => {
    const model = toolModel(
      { tool: "edit_mind", input: { part: "团队里有两个人请假", instruction: "Shorten it" } },
      "Done.",
    );
    const { core, mind, client } = await setUp(model);
    writeMind(client, [
      note("Sales were really strong."),
      note("Margins were really thin."),
      note("团队里有两个人请假，进度 really 很慢。"),
    ]);
    await client.settled();

    await ask(core, { text: "把第三段缩短", mindId: mind.id });

    await client.settled();
    const shown = shownWithChanges(client);
    expect(shown.slice(0, 2)).toEqual(["Sales were really strong.", "Margins were really thin."]);
    expect(shown[2]).toContain("[-really -]");
  });

  // protects=the model is told which sentences are no longer in the text, so what it says was removed is what was; fails_when=the result names none, or names a sentence that stays; no_claim=how the model words its reply.
  test("an edit's result names the sentences that are no longer in the text", async () => {
    const model = scriptedModel(
      (call: ModelCall): ScriptedReply => {
        const passage = /<passage>\n([\s\S]*?)\n<\/passage>/.exec(call.prompt)?.[1];
        if (passage !== undefined) {
          return {
            text: `${passage.replace("Work is full time. ", "")}\n<why>Removed the hours.</why>`,
          };
        }
        return call.results.length === 0
          ? {
              calls: [{ tool: "edit_mind", input: { instruction: "Remove the part about hours" } }],
            }
          : { text: "Done." };
      },
      { generate: judgesNothing },
    );
    const { core, mind, client } = await setUp(model);
    writeMind(client, [note("Pay is monthly. Work is full time. The post is senior.")]);
    await client.settled();

    await ask(core, { text: "Remove the part about the hours", mindId: mind.id });

    const told = lastResult(model);
    expect(told).toContain(
      "What it does to the User's sentences there: 1 taken out whole (“Work is full time.”); 2 kept word for word.",
    );
    expect(told).not.toContain("“Pay is monthly.”");
  });

  // protects=the result names what the Mind really lost, not what the rewrite left out: a paragraph the reply drops stays unless the reply quotes it between <removed> and </removed>, and the model isn't told it went; fails_when=the result lists a paragraph that is still there, or leaves out one that went; no_claim=how the model words its reply.
  test.each([
    {
      asked: "Make it shorter",
      stays: true,
      notes: ["Pay is monthly.", "Work is full time, Monday to Friday."],
    },
    {
      asked: "删去整个“工作安排”部分，其他部分保持不变。",
      stays: false,
      notes: ["薪酬按月发放。", "全职，周一至周五上班。"],
    },
  ])(
    "a paragraph the reply leaves out is told as gone only when it went: $asked",
    async ({ asked, stays, notes }) => {
      const model = scriptedModel(
        (call: ModelCall): ScriptedReply => {
          const passage = /<passage>\n([\s\S]*?)\n<\/passage>/.exec(call.prompt)?.[1];
          if (passage !== undefined) {
            const [first, second] = passage.split("\n\n");
            return {
              text: `${first} Noted.${stays ? "" : `\n\n<removed>${second}</removed>`}\n<why>Done.</why>`,
            };
          }
          return call.results.length === 0
            ? { calls: [{ tool: "edit_mind", input: { instruction: asked } }] }
            : { text: "Done." };
        },
        { generate: judgesNothing },
      );
      const { core, mind, client } = await setUp(model);
      writeMind(client, [note(notes[0] as string), note(notes[1] as string)]);
      await client.settled();

      await ask(core, { text: asked, mindId: mind.id });

      await client.settled();
      const told = lastResult(model);
      // A reply by names that doesn't name a paragraph is told it stays as it was, never that it was left out (#2356).
      expect(told.includes(`What the rewrite didn't name stays as it was: “${notes[1]}”`)).toBe(
        stays,
      );
      expect(told.includes(`taken out whole (“${notes[1]}”)`)).toBe(!stays);
      expect(told).not.toContain("they are still in the text");
      expect(told.includes("What it does to the User's sentences there")).toBe(!stays);
      expect(shownWithChanges(client).join(" ").includes(`- ${notes[1]}`)).toBe(!stays);
    },
  );

  // protects=a list item the rewrite takes out is told as gone, not as still there, so the reply says it was deleted (#2180); in Chinese too; fails_when=the result says the removed item stayed, or names another item as gone; no_claim=how the model words its reply.
  test.each([
    {
      asked: "Delete the deposit item, leave the rest",
      items: [
        "Rent is 98,000 a month.",
        "Six parking spaces come with it.",
        "The deposit is three months' rent.",
      ],
    },
    {
      asked: "把押金那一条删掉，其他不变。",
      items: ["月租金为九万八千元。", "附带六个停车位。", "押金为三个月租金。"],
    },
  ])("a list item the rewrite takes out is told as gone: $asked", async ({ asked, items }) => {
    const [kept, also, gone] = items as [string, string, string];
    const model = scriptedModel(
      (call: ModelCall): ScriptedReply => {
        const passage = /<passage>\n([\s\S]*?)\n<\/passage>/.exec(call.prompt)?.[1];
        if (passage !== undefined) {
          return {
            text: `${passage.replace(`- ${gone}`, `<removed>- ${gone}</removed>`)}\n<why>Done.</why>`,
          };
        }
        return call.results.length === 0
          ? { calls: [{ tool: "edit_mind", input: { instruction: asked } }] }
          : { text: "Done." };
      },
      { generate: judgesNothing },
    );
    const { core, mind, client } = await setUp(model);
    writeMind(client, [
      {
        type: "bulletList",
        content: items.map((item) => ({ type: "listItem", content: [note(item)] })),
      },
    ]);
    await client.settled();

    await ask(core, { text: asked, mindId: mind.id });

    await client.settled();
    const told = lastResult(model);
    expect(told).toContain(
      `What it does to the User's sentences there: 1 taken out whole (“${gone}”)`,
    );
    expect(told).not.toContain("they are still in the text");
    expect(told).not.toContain(`“${kept}”`);
    expect(told).not.toContain(`“${also}”`);
    await resolveChanges(client, "accept");
    expect(shownWithChanges(client)).toEqual([kept, also]);
  });

  // protects=a quote the Note doesn't have word for word refuses the change, and the model is told so, so the reply says nothing changed (#2180); in Chinese too; fails_when=the rest applies, the model isn't told, or is told it went; no_claim=how the model words its reply.
  test.each([
    {
      asked: "Drop the bit about the boats",
      lines: ["Pay is monthly.", "Boats leave at high water."],
      quote: "Boats wait for the tide.",
    },
    {
      asked: "删掉关于船的那句",
      lines: ["薪酬按月发放。", "船只在涨潮时出港。"],
      quote: "船只等待潮水。",
    },
  ])(
    "a quote the Note doesn't have changes nothing, and is told: $asked",
    async ({ asked, lines, quote }) => {
      const model = scriptedModel(
        (call: ModelCall): ScriptedReply => {
          const passage = /<passage>\n([\s\S]*?)\n<\/passage>/.exec(call.prompt)?.[1];
          if (passage !== undefined) {
            return { text: `${lines[0]} Noted.\n\n<removed>${quote}</removed>\n<why>Done.</why>` };
          }
          return call.results.length === 0
            ? { calls: [{ tool: "edit_mind", input: { instruction: asked } }] }
            : { text: "Done." };
        },
        { generate: judgesNothing },
      );
      const { core, mind, client } = await setUp(model);
      writeMind(
        client,
        lines.map((line) => note(line)),
      );
      await client.settled();

      await ask(core, { text: asked, mindId: mind.id });

      await client.settled();
      const told = lastResult(model);
      expect(told).toContain(
        `the rewrite marked text to take out that isn't there word for word in one place: “${quote}”`,
      );
      expect(told).not.toContain("What it does to the User's sentences there");
      expect(shownWithChanges(client)).toEqual(lines);
    },
  );

  // protects=the assistant's edit sees the Note's paragraphs with names, and a reply that names the one it rewrites changes that one in place while the others stay; one that names a paragraph the Note hasn't refuses the change and the model is told nothing changed (#2356); English and Chinese; fails_when=the passage has no names, another paragraph is written over, or a misnamed reply changes anything or reads as done; no_claim=how the model words its reply.
  test.each([
    {
      asked: "Make the parking line say 120",
      lines: ["Rent is 1,200 a month.", "Parking is 100 a month.", "Water is 30 a month."],
      named: "¶2 Parking is 120 a month.",
      now: "Parking is 120 a month.",
    },
    {
      asked: "把停车那行改成120元",
      lines: ["房租每月1200元。", "停车每月100元。", "水费每月30元。"],
      named: "¶2 停车每月120元。",
      now: "停车每月120元。",
    },
  ])(
    "a named rewrite changes the paragraph it names; a misnamed one changes nothing: $asked",
    async (each) => {
      const passages: string[] = [];
      let misname = false;
      const model = scriptedModel(
        (call: ModelCall): ScriptedReply => {
          const passage = /<passage>\n([\s\S]*?)\n<\/passage>/.exec(call.prompt)?.[1];
          if (passage !== undefined) {
            passages.push(passage);
            return {
              text: `${misname ? each.named.replace("¶2", "¶7") : each.named}\n<why>Done.</why>`,
            };
          }
          return call.results.length === 0
            ? { calls: [{ tool: "edit_mind", input: { instruction: each.asked } }] }
            : { text: "Done." };
        },
        { generate: judgesNothing },
      );
      const { core, mind, client } = await setUp(model);
      writeMind(
        client,
        each.lines.map((line) => note(line)),
      );
      await client.settled();

      misname = true;
      await ask(core, { text: each.asked, mindId: mind.id });
      await client.settled();
      expect(lastResult(model)).toContain(
        "didn't say clearly which paragraph each of its own replaces",
      );
      expect(shownWithChanges(client)).toEqual(each.lines);

      misname = false;
      await ask(core, { text: each.asked, mindId: mind.id });
      await client.settled();
      expect(passages[0]).toBe(
        each.lines.map((line, index) => `¶${index + 1} ${line}`).join("\n\n"),
      );
      await resolveChanges(client, "accept");
      expect(shownWithChanges(client)).toEqual([each.lines[0], each.now, each.lines[2]]);
    },
  );

  // protects=a rewrite the assistant asks for that names a paragraph twice, or one the Note hasn't, changes nothing (#2356): the Answer's change fails with the problem whose plain line says so, the model is told nothing changed, nothing waits, and the Note is byte for byte as it was; English and Chinese; fails_when=any of the rewrite goes in or waits, or the change reads as made; no_claim=how often a real model misnames.
  test.each([
    {
      asked: "Make the parking line say 120",
      lines: ["Rent is 1,200 a month.", "Parking is 100 a month.", "Water is 30 a month."],
      reply: "¶2 Parking is 120 a month.\n\n¶2 Parking is paid by card.",
    },
    {
      asked: "Make the parking line say 120",
      lines: ["Rent is 1,200 a month.", "Parking is 100 a month.", "Water is 30 a month."],
      reply: "¶6 Parking is 120 a month.",
    },
    {
      asked: "把停车那行改成120元",
      lines: ["房租每月1200元。", "停车每月100元。", "水费每月30元。"],
      reply: "¶2 停车每月120元。\n\n¶2 停车费刷卡支付。",
    },
    {
      asked: "把停车那行改成120元",
      lines: ["房租每月1200元。", "停车每月100元。", "水费每月30元。"],
      reply: "¶6 停车每月120元。",
    },
  ])(
    "a rewrite that names a paragraph wrongly is refused, the Note as it was: $reply",
    async ({ asked, lines, reply }) => {
      const model = scriptedModel(
        (call: ModelCall): ScriptedReply => {
          if (call.prompt.includes("<passage>")) return { text: `${reply}\n<why>Done.</why>` };
          return call.results.length === 0
            ? { calls: [{ tool: "edit_mind", input: { instruction: asked } }] }
            : { text: "Done." };
        },
        { generate: judgesNothing },
      );
      const { core, mind, client } = await setUp(model);
      writeMind(
        client,
        lines.map((line) => note(line)),
      );
      await client.settled();
      const before = client.blocks.toString();

      const answer = await ask(core, { text: asked, mindId: mind.id });
      await client.settled();

      expect(mindCalls(answer)[0]?.mindProblem).toEqual({ kind: "misnamed", mindId: mind.id });
      expect(lastResult(model)).toContain(
        "didn't say clearly which paragraph each of its own replaces",
      );
      expect(pendingProposals(client.blocks)).toEqual([]);
      expect(client.blocks.toString()).toBe(before);
      expect(shownWithChanges(client)).toEqual(lines);
    },
  );

  // protects=the length the model is told is the Note's once the change is in, with the paragraphs the reply left out and kept, not the reply's words alone (#880, #2180); in Chinese too; fails_when=the length counts only the rewritten paragraph; no_claim=how the model words its reply.
  test.each([
    {
      asked: "Make the parking line shorter",
      lines: [
        "The rent is due on the first of each month.",
        "Parking is 100 a month and the space is in the north garage.",
        "Water is billed each quarter.",
      ],
      reply: "Parking is 100 a month, in the north garage.",
      went: "from 28 to 24 words: 0.9 times as long",
    },
    {
      asked: "把停车那一行改短",
      lines: ["租金每月1200元。", "停车每月100元，车位在北区车库。", "水费每月30元。"],
      reply: "停车每月100元。",
      went: "from 25 to 18 characters: 0.7 times as long",
    },
  ])("the length told counts what the reply left out and kept: $asked", async (each) => {
    const model = scriptedModel(
      (call: ModelCall): ScriptedReply => {
        if (call.prompt.includes("<passage>")) return { text: each.reply };
        return call.results.length === 0
          ? { calls: [{ tool: "edit_mind", input: { instruction: each.asked } }] }
          : { text: "Done." };
      },
      { generate: judgesNothing },
    );
    const { core, mind, client } = await setUp(model);
    writeMind(
      client,
      each.lines.map((line) => note(line)),
    );
    await client.settled();

    await ask(core, { text: each.asked, mindId: mind.id });

    await client.settled();
    expect(lastResult(model)).toContain(`(${each.went})`);
    const shown = shownWithChanges(client);
    expect(shown).toHaveLength(3);
    expect([shown[0], shown[2]]).toEqual([each.lines[0], each.lines[2]]);
  });

  // protects=a rewrite that answers with no text and a comment, for a request that doesn't ask to remove, is a failure whose result says the text is as it was; fails_when=the model is left with the comment alone and repeats "already removed"; no_claim=how the model words its reply.
  test("a rewrite's comment with no text is reported as nothing changed, whatever it says", async () => {
    const model = scriptedModel(
      (call: ModelCall): ScriptedReply => {
        if (/<passage>/.test(call.prompt))
          return { text: "<why>The section was already removed.</why>" };
        return call.results.length === 0
          ? { calls: [{ tool: "edit_mind", input: { instruction: "Tidy the section" } }] }
          : { text: "Done." };
      },
      { generate: judgesNothing },
    );
    const { core, mind, client } = await setUp(model);
    writeMind(client, [note("Pay is monthly."), note("Work is full time.")]);
    await client.settled();
    const before = shownWithChanges(client);

    await ask(core, { text: "Tidy it", mindId: mind.id });

    await client.settled();
    expect(shownWithChanges(client)).toEqual(before);
    expect(lastResult(model)).toContain("The section was already removed.");
    expect(lastResult(model)).toContain(
      "the text is as it was: don't say it was changed, removed or already done",
    );
  });

  // protects=a section the Mind doesn't have is refused with the Mind's headings, so the model can name one on its next call; fails_when=the refusal gives no headings, or something is changed; no_claim=that a real model then names one.
  test("a section the Mind doesn't have is refused with the Mind's own headings", async () => {
    const model = toolModel(
      { tool: "edit_mind", input: { part: "Hours.", instruction: "Remove it" } },
      "Done.",
    );
    const { core, mind, client } = await setUp(model);
    writeMind(client, [
      heading(2, "Role"),
      note("The post is senior."),
      heading(2, "Working pattern"),
      note("Full time."),
    ]);
    await client.settled();
    const before = shownWithChanges(client);

    await ask(core, { text: "Remove the part about the hours", mindId: mind.id });

    await client.settled();
    expect(shownWithChanges(client)).toEqual(before);
    expect(lastResult(model)).toContain("its headings are “Role”, “Working pattern”");
  });

  // protects=a wrong start is refused instead of the request's ordinal overriding the model; fails_when=the paragraph the pattern guessed is edited anyway; no_claim=that a real model chooses a wrong start.
  test("a wrong start does not fall back to the paragraph the request names", async () => {
    const model = toolModel(
      { tool: "edit_mind", input: { part: "Nothing starts like this", instruction: "Shorten it" } },
      "Done.",
    );
    const { core, mind, client } = await setUp(model);
    writeMind(client, [
      note("Sales were really strong."),
      note("Margins were really thin."),
      note("团队里有两个人请假，进度 really 很慢。"),
    ]);
    await client.settled();
    const before = shownWithChanges(client);

    const answer = await ask(core, { text: "Shorten the third paragraph", mindId: mind.id });

    await client.settled();
    expect(shownWithChanges(client)).toEqual(before);
    expect(mindCalls(answer)[0]).toMatchObject({
      status: "failed",
      mindProblem: { kind: "no-heading", mindId: mind.id, heading: "Nothing starts like this" },
    });
    expect(lastResult(model)).toContain(
      "there is no heading or paragraph “Nothing starts like this” in it",
    );
  });

  // protects=the User's own first-person words are written as given, whatever they say of finding or looking; fails_when=they are taken for the assistant's talk of searching and left out; no_claim=none beyond protects.
  test("“Add to my notes: I found three issues…” writes that sentence", async () => {
    const sentence = "I found three issues in the lease, and I looked at the break clause twice.";
    const model = toolModel({ tool: "add_to_mind", input: { content: sentence } }, "Added.");
    const { core, mind, client } = await setUp(model);

    await ask(core, { text: `Add to my notes: ${sentence}`, mindId: mind.id });

    await client.settled();
    expect(shownWithChanges(client)).toContain(`+ ${sentence}`);
  });

  // protects=read_mind gives another Mind's text, as the Mind in focus is read; fails_when=the model gets nothing, or the wrong Mind; no_claim=none beyond protects.
  test("read_mind gives the Mind the User names", async () => {
    const model = toolModel({ tool: "read_mind", input: { mind: "“project PLAN”" } }, "Read it.");
    const { core, mind } = await setUp(model);
    const plan = await core.createMind({ title: "Project plan" });
    const planClient = await connectToMind(core, plan.id);
    writeMind(planClient, [heading(2, "Decisions"), note("Hire a designer.")]);
    await planClient.settled();

    await ask(core, { text: "What does the project plan decide?", mindId: mind.id });

    expect(lastResult(model)).toBe(
      ['<mind name="Project plan">', "## Decisions", "", "Hire a designer.", "</mind>"].join("\n"),
    );
  });
});

const blockIdAt = (client: MindClient, index: number): string => {
  const block = client.blocks.get(index);
  const id = "getAttribute" in block ? block.getAttribute("id") : undefined;
  if (typeof id !== "string") throw new Error("That Block has no id.");
  return id;
};

describe("New Blocks come in as the model writes them", { timeout: 30_000 }, () => {
  const CONTENT = "## Risks\n\nThe supplier is late.\n\nThe courier contract renews in February.";

  /** A model that adds CONTENT, its input streamed, held back from "courier" on until `until`. */
  function streamingAdd(until: Promise<void>) {
    const after = JSON.stringify({ content: CONTENT }).indexOf("courier");
    return scriptedModel(
      ({ results }): ScriptedReply =>
        results.length === 0
          ? {
              calls: [{ tool: "add_to_mind", input: { content: CONTENT }, streamInput: true }],
              pause: { after, until },
            }
          : { text: "Added a risks section." },
      { generate: judgesNothing },
    );
  }

  /** Each "mind.writing" event, in order, as they come: whether it is writing. */
  const writingEvents = (core: Core) => {
    const seen: { writing: boolean }[] = [];
    core.on("mind.writing", ({ place }) => seen.push({ writing: place !== null }));
    return seen;
  };

  // protects=each Block the model finishes goes into the Mind as a change while the rest is still being written, with "Writing…" where the next goes, and all of them once it ends, none twice; fails_when=nothing shows until the call ends, a Block is written twice, or Writing… stays; no_claim=how a real provider chunks its input.
  test("finished Blocks are in the Mind while the rest is written, then all of them, once each", async () => {
    let release: () => void = () => undefined;
    const until = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { core, mind, client } = await setUp(streamingAdd(until));
    const seen = writingEvents(core);
    const asked = await core.askInConversation({ text: "Add a risks section", mindId: mind.id });
    if (!asked.asked) throw new Error("Not asked.");

    await expect
      .poll(() => shownWithChanges(client), { timeout: 10_000 })
      .toEqual([
        "Summary",
        "The quarter was very good, and sales were really strong.",
        "+ Risks",
        "+ The supplier is late.",
      ]);
    expect(seen.at(-1)?.writing).toBe(true);
    // The card says so while the call is still being written.
    const stored = async () => {
      const { messages } = await core.getConversation(asked.conversation.id);
      const answer = messages.find((message) => message.id === asked.answerId);
      return answer?.kind === "answer" ? changesIn(answer) : [];
    };
    await expect.poll(stored).toEqual([
      {
        mindId: mind.id,
        created: false,
        request: expect.any(String),
        proposals: 2,
        paragraphs: 1,
      },
    ]);

    release();
    expect((await answerEnded(core, asked.answerId)).event).toBe("finished");
    await client.settled();
    expect(shownWithChanges(client)).toEqual([
      "Summary",
      "The quarter was very good, and sales were really strong.",
      "+ Risks",
      "+ The supplier is late.",
      "+ The courier contract renews in February.",
    ]);
    expect(seen.at(-1)?.writing).toBe(false);
    expect(await checkpointsOf(core, mind.id)).toHaveLength(1);
  });

  // protects=a call that names another Mind writes its Blocks there as they come, never first into the Mind in focus; fails_when=Blocks show in the focused Mind, even for a moment; no_claim=a model that names the Mind after its content.
  test("a call naming another Mind writes there as it comes, never into the Mind in focus", async () => {
    const input = { mind: "Project plan", content: CONTENT };
    const after = JSON.stringify(input).indexOf("courier");
    const { core, mind, client } = await setUp(
      scriptedModel(
        ({ results }): ScriptedReply =>
          results.length === 0
            ? {
                calls: [{ tool: "add_to_mind", input, streamInput: true }],
                pause: { after, until: new Promise(() => undefined) },
              }
            : { text: "Added." },
        { generate: judgesNothing, chunkSize: 4 },
      ),
    );
    const plan = await core.createMind({ title: "Project plan" });
    const planClient = await connectToMind(core, plan.id);
    let focusedChanged = false;
    client.blocks.observeDeep(() => {
      if (pendingProposals(client.blocks).length > 0) focusedChanged = true;
    });

    const asked = await core.askInConversation({
      text: "Add risks to Project plan",
      mindId: mind.id,
    });
    if (!asked.asked) throw new Error("Not asked.");
    await expect
      .poll(() => shownWithChanges(planClient), { timeout: 10_000 })
      .toEqual(["+ Risks", "+ The supplier is late."]);
    expect(focusedChanged).toBe(false);
    await core.stopConversationAnswer({
      conversationId: asked.conversation.id,
      answerId: asked.answerId,
    });
  });

  // protects=a write the User stops halfway is recorded for the next turn with the changes it kept and their fate, never "nothing changed", in English and Chinese (#2834); fails_when=the next turn reads nothing changed though the Note shows the kept Blocks; no_claim=none beyond protects.
  test.each(["en", "zh-CN"] as const)(
    "a write stopped halfway is recorded with what it kept (%s)",
    async (language) => {
      const after = JSON.stringify({ content: CONTENT }).indexOf("courier");
      const model = scriptedModel((call): ScriptedReply => {
        if (call.prompt.includes("<tool-record>")) {
          return { text: "A risks section is waiting for you." };
        }
        return call.results.length === 0
          ? {
              calls: [{ tool: "add_to_mind", input: { content: CONTENT }, streamInput: true }],
              pause: { after, until: new Promise(() => undefined) },
            }
          : { text: "Added a risks section." };
      });
      const { core, mind, client } = await setUp(model);
      await core.updateSettings({ user: { language } });
      const asked = await core.askInConversation({ text: "Add a risks section", mindId: mind.id });
      if (!asked.asked) throw new Error("Not asked.");
      const ended = answerEnded(core, asked.answerId);
      await expect
        .poll(() => shownWithChanges(client), { timeout: 10_000 })
        .toContain("+ The supplier is late.");
      await core.stopConversationAnswer({
        conversationId: asked.conversation.id,
        answerId: asked.answerId,
      });
      expect(await ended).toMatchObject({ payload: { status: "stopped" } });
      // The Note keeps what the write put in it, and the next turn is told so.
      expect(shownWithChanges(client)).toContain("+ The supplier is late.");
      const next = await core.askInConversation({
        conversationId: asked.conversation.id,
        text: language === "en" ? "What did you change?" : "你改了什么？",
        mindId: mind.id,
      });
      if (!next.asked) throw new Error("Not asked.");
      const nextEnded = answerEnded(core, next.answerId);
      await nextEnded;
      const prompt = promptOf(model, 1)
        .map((message) => message.text)
        .join("\n");
      expect(prompt).toContain(
        "- add_to_mind “Q3 review”: proposed 2 new Blocks, waiting for the User, and it didn't finish",
      );
    },
  );

  test("a write stopped before any of it was kept still reads nothing changed", async () => {
    const after = JSON.stringify({ content: CONTENT }).indexOf("Risks");
    const model = scriptedModel((call): ScriptedReply => {
      if (call.prompt.includes("<tool-record>")) return { text: "Nothing was added." };
      return call.results.length === 0
        ? {
            calls: [{ tool: "add_to_mind", input: { content: CONTENT }, streamInput: true }],
            pause: { after, until: new Promise(() => undefined) },
          }
        : { text: "Adding." };
    });
    const { core, mind } = await setUp(model);
    const asked = await core.askInConversation({ text: "Add a risks section", mindId: mind.id });
    if (!asked.asked) throw new Error("Not asked.");
    const calls = async () => {
      const { messages } = await core.getConversation(asked.conversation.id);
      const answer = messages.find((message) => message.id === asked.answerId);
      return answer?.kind === "answer" ? answer.toolCalls : [];
    };
    await expect.poll(calls, { timeout: 10_000 }).toHaveLength(1);
    const ended = answerEnded(core, asked.answerId);
    await core.stopConversationAnswer({
      conversationId: asked.conversation.id,
      answerId: asked.answerId,
    });
    expect(await ended).toMatchObject({ payload: { status: "stopped" } });
    const next = await core.askInConversation({
      conversationId: asked.conversation.id,
      text: "What did you change?",
      mindId: mind.id,
    });
    if (!next.asked) throw new Error("Not asked.");
    const nextEnded = answerEnded(core, next.answerId);
    await nextEnded;
    const prompt = promptOf(model, 1)
      .map((message) => message.text)
      .join("\n");
    expect(prompt).toMatch(/- add_to_mind [^\n]*: nothing changed/);
  });

  // protects=a model that writes its content before naming the Mind gets its Blocks taken back from the Mind in focus and written into the one it named, once each, with nothing left behind; fails_when=a streamed Block stays in the focused Mind, or one is written twice; no_claim=how long the take-back shows.
  test("content written before the Mind is named is taken back from the Mind in focus and goes to the one named", async () => {
    // Content first, then the Mind: against the schema's order, as a model may write it.
    const input = { content: CONTENT, mind: "Project plan" };
    const { core, mind, client } = await setUp(
      scriptedModel(
        ({ results }): ScriptedReply =>
          results.length === 0
            ? { calls: [{ tool: "add_to_mind", input, streamInput: true }] }
            : { text: "Added." },
        { generate: judgesNothing, chunkSize: 4 },
      ),
    );
    const plan = await core.createMind({ title: "Project plan" });
    const planClient = await connectToMind(core, plan.id);
    let streamedHere = false;
    client.blocks.observeDeep(() => {
      if (pendingProposals(client.blocks).length > 0) streamedHere = true;
    });

    const asked = await core.askInConversation({ text: "Add risks", mindId: mind.id });
    if (!asked.asked) throw new Error("Not asked.");
    expect((await answerEnded(core, asked.answerId)).event).toBe("finished");
    await client.settled();
    await planClient.settled();

    expect(streamedHere).toBe(true);
    expect(shownWithChanges(client)).toEqual([
      "Summary",
      "The quarter was very good, and sales were really strong.",
    ]);
    expect(pendingProposals(client.blocks)).toEqual([]);
    expect(shownWithChanges(planClient)).toEqual([
      "+ Risks",
      "+ The supplier is late.",
      "+ The courier contract renews in February.",
    ]);
  });

  // protects=Stop while the model writes keeps the Blocks already written, as changes, on the Answer's card, and Writing… goes; fails_when=they vanish, or the card has no row for them; no_claim=none beyond protects.
  test("Stop keeps the Blocks already written, as changes on the card", async () => {
    const { core, mind, client } = await setUp(streamingAdd(new Promise(() => undefined)));
    const seen = writingEvents(core);
    const asked = await core.askInConversation({ text: "Add a risks section", mindId: mind.id });
    if (!asked.asked) throw new Error("Not asked.");
    await expect.poll(() => pendingProposals(client.blocks).length, { timeout: 10_000 }).toBe(2);

    await core.stopConversationAnswer({
      conversationId: asked.conversation.id,
      answerId: asked.answerId,
    });
    await client.settled();
    expect(pendingProposals(client.blocks)).toHaveLength(2);
    expect(seen.at(-1)?.writing).toBe(false);
    const { messages } = await core.getConversation(asked.conversation.id);
    const stopped = messages.find((message) => message.id === asked.answerId);
    if (stopped?.kind !== "answer") throw new Error("No Answer.");
    expect(changesIn(stopped)).toEqual([
      {
        mindId: mind.id,
        created: false,
        request: expect.any(String),
        proposals: 2,
        paragraphs: 1,
      },
    ]);
  });

  /**
   * A model that writes CONTENT and a third paragraph with `tool`, its input streamed; `cut`: the
   * reply reaches its output limit inside the third paragraph, so the call is never whole.
   */
  function writing(tool: "add_to_mind" | "create_mind", cut: boolean) {
    const content = `${CONTENT}\n\nThe warehouse lease ends in March.`;
    const input = tool === "create_mind" ? { title: "Risks", content } : { content };
    const json = JSON.stringify(input);
    return scriptedModel(
      ({ results }): ScriptedReply =>
        results.length === 0
          ? {
              calls: [
                {
                  tool,
                  input,
                  streamInput: true,
                  ...(cut && { raw: json.slice(0, json.indexOf("lease ends")) }),
                },
              ],
              cutOff: cut,
            }
          : { text: "Added a risks section." },
      { generate: judgesNothing },
    );
  }

  // protects=a write cut at its output limit partway leaves the Note as it was, with no Note made for it, and asks nothing more, so Try again can't write it twice; fails_when=the paragraphs it finished stay, a Note it made stays, or a second request carries the cut call back (#2275).
  test.each(["add_to_mind", "create_mind"] as const)(
    "%s cut at its limit takes back what it wrote, where a whole one stays",
    async (tool) => {
      const whole = await setUp(writing(tool, false));
      await ask(whole.core, { text: "Add a risks section", mindId: whole.mind.id });
      await whole.client.settled();
      const model = writing(tool, true);
      const { core, mind, client } = await setUp(model);

      const answer = await ask(core, { text: "Add a risks section", mindId: mind.id }, "failed");

      await client.settled();
      expect(answer.errorKind).toBe("cut-short");
      expect(answerRequests(model)).toHaveLength(1);
      expect(changesIn(answer)).toEqual([]);
      const before = ["Summary", "The quarter was very good, and sales were really strong."];
      expect(shownWithChanges(client)).toEqual(before);
      const risks = async (each: Core) =>
        (await each.listMinds()).filter((listed) => listed.title === "Risks");
      if (tool === "create_mind") {
        expect(await risks(whole.core)).toHaveLength(1);
        expect(await risks(core)).toEqual([]);
      } else {
        expect(shownWithChanges(whole.client)).toEqual([
          ...before,
          "+ Risks",
          "+ The supplier is late.",
          "+ The courier contract renews in February.",
          "+ The warehouse lease ends in March.",
        ]);
      }
    },
  );
});

describe("A name that fits several places asks which one", { timeout: 30_000 }, () => {
  const PART_1 = "Part one was very good, and sales were really strong.";
  const PART_2 = "Part two was very late, and the courier was really slow.";
  const TWO_SUMMARIES = () => [
    heading(1, "Part 1"),
    heading(2, "Summary"),
    note(PART_1),
    heading(1, "Part 2"),
    heading(2, "Summary"),
    note(PART_2),
  ];
  const ASKS_WHICH =
    "There are 2 headings called “Summary”: under “Part 1” and under “Part 2”. Which one?";

  async function withBlocks(model: MockLanguageModelV4, blocks: JSONContent[]) {
    const set = await setUp(model);
    writeMind(set.client, blocks);
    await set.client.settled();
    return set;
  }

  /** The Mind still reads as it was, and nothing waits or was saved. */
  async function expectUntouched(
    { core, mind, client }: Awaited<ReturnType<typeof setUp>>,
    shown: string[],
  ) {
    await client.settled();
    expect(shownWithChanges(client)).toEqual(shown);
    expect(pendingProposals(client.blocks)).toEqual([]);
    expect(await checkpointsOf(core, mind.id)).toHaveLength(0);
  }

  // protects=a section name on two headings changes nothing and the model is told to ask, naming both places; fails_when=the first heading is changed, or the places aren't named by their parent headings; no_claim=how a real model words the question.
  test("edit_mind on two headings called Summary changes nothing and names both places", async () => {
    const model = toolModel(
      { tool: "edit_mind", input: { part: "Summary", instruction: "Shorten it" } },
      "There are two. Which one?",
    );
    const set = await withBlocks(model, TWO_SUMMARIES());

    const answer = await ask(set.core, { text: "Make the Summary shorter", mindId: set.mind.id });

    expect(mindCalls(answer)[0]?.status).toBe("failed");
    expect(mindCalls(answer)[0]?.mindProblem).toEqual({
      kind: "several-places",
      mindId: set.mind.id,
      name: "Summary",
      adding: false,
    });
    expect(changesIn(answer)).toEqual([]);
    expect(lastResult(model)).toContain(`"${ASKS_WHICH}"`);
    expect(lastResult(model)).toContain(`as in part: "Part 1 > Summary"`);
    expect(model.doStreamCalls).toHaveLength(2);
    await expectUntouched(set, ["Part 1", "Summary", PART_1, "Part 2", "Summary", PART_2]);
  });

  // protects=naming the parent heading picks one of two same-named headings; fails_when=the other section changes, or the first is changed because it comes first; no_claim=none beyond protects.
  test("edit_mind on Part 2 > Summary changes that section only", async () => {
    const model = toolModel(
      { tool: "edit_mind", input: { part: "Part 2 > Summary", instruction: "Shorten it" } },
      "Shortened the summary under Part 2.",
    );
    const set = await withBlocks(model, TWO_SUMMARIES());

    const answer = await ask(set.core, {
      text: "Make the Summary under Part 2 shorter",
      mindId: set.mind.id,
    });

    await set.client.settled();
    expect(mindCalls(answer)[0]?.status).toBe("done");
    expect(shownWithChanges(set.client)).toEqual([
      "Part 1",
      "Summary",
      PART_1,
      "Part 2",
      "Summary",
      "Part two was [-very -]late, and the courier was [-really -]slow.",
    ]);
  });

  // protects=the headings a name is under are matched like any name, whole text first: "Chapter 1" is not "Chapter 10", the quotes round each heading are dropped, and a start under the named parent counts though a whole name sits elsewhere; fails_when=a section under Chapter 10 is changed for Chapter 1, the quoted path isn't found, or "Part 2 > Summary" fails because Part 2 holds only "Summary of Q3"; no_claim=none beyond protects.
  test.each([
    {
      what: "Chapter 1 is not Chapter 10",
      part: "Chapter 1 > Notes",
      blocks: [
        heading(1, "Chapter 1"),
        heading(2, "Notes"),
        note("One was very short."),
        heading(1, "Chapter 10"),
        heading(2, "Notes"),
        note("Ten was very long."),
      ],
      shown: [
        "Chapter 1",
        "Notes",
        "One was [-very -]short.",
        "Chapter 10",
        "Notes",
        "Ten was very long.",
      ],
    },
    {
      what: "quotes round each heading",
      part: "“Part 2” > “Summary”",
      blocks: TWO_SUMMARIES(),
      shown: [
        "Part 1",
        "Summary",
        PART_1,
        "Part 2",
        "Summary",
        "Part two was [-very -]late, and the courier was [-really -]slow.",
      ],
    },
    {
      what: "a start under the named parent, a whole name elsewhere",
      part: "Part 2 > Summary",
      blocks: [
        heading(1, "Part 1"),
        heading(2, "Summary"),
        note("One was very short."),
        heading(1, "Part 2"),
        heading(2, "Summary of Q3"),
        note("Two was very long."),
      ],
      shown: [
        "Part 1",
        "Summary",
        "One was very short.",
        "Part 2",
        "Summary of Q3",
        "Two was [-very -]long.",
      ],
    },
  ])("a path to a section: $what", async ({ part, blocks, shown }) => {
    const model = toolModel(
      { tool: "edit_mind", input: { part, instruction: "Shorten it" } },
      "Shortened it.",
    );
    const set = await withBlocks(model, blocks);

    const answer = await ask(set.core, { text: "Shorten that section", mindId: set.mind.id });

    await set.client.settled();
    expect(mindCalls(answer)[0]?.status).toBe("done");
    expect(shownWithChanges(set.client)).toEqual(shown);
  });

  // protects=the question echoes the heading's own case, not the model's; fails_when=a heading typed in lower case is asked about in lower case; no_claim=none beyond protects.
  test("the question names the heading as written in the Mind", async () => {
    const model = toolModel(
      { tool: "edit_mind", input: { part: "summary", instruction: "Shorten it" } },
      "Which one?",
    );
    const set = await withBlocks(model, TWO_SUMMARIES());

    await ask(set.core, { text: "Make the summary shorter", mindId: set.mind.id });

    expect(lastResult(model)).toContain(`"${ASKS_WHICH}"`);
    expect(lastResult(model)).toContain(`as in part: "Part 1 > Summary"`);
  });

  // protects=a name on one heading behaves as before: the whole text wins over a start, and a start is enough alone; fails_when=either case asks which, or changes another section; no_claim=none beyond protects.
  test.each(["summary", "Summary of"])("a single match is changed as before (%s)", async (part) => {
    const model = toolModel(
      { tool: "edit_mind", input: { part, instruction: "Shorten it" } },
      "Shortened it.",
    );
    const set = await withBlocks(model, [
      heading(2, "Summary of risks"),
      note("Risk one is very small."),
      heading(2, "Summary"),
      note("Sales were really strong."),
    ]);

    await ask(set.core, { text: "Shorten the summary", mindId: set.mind.id });

    await set.client.settled();
    const [risks, risksText, summary, summaryText] = shownWithChanges(set.client);
    expect([risks, summary]).toEqual(["Summary of risks", "Summary"]);
    if (part === "summary") {
      expect([risksText, summaryText]).toEqual([
        "Risk one is very small.",
        "Sales were [-really -]strong.",
      ]);
    } else {
      expect([risksText, summaryText]).toEqual([
        "Risk one is [-very -]small.",
        "Sales were really strong.",
      ]);
    }
  });

  // protects=places with the same parent, or none, are told apart by number, and the model is told what the User can do; fails_when=two places are both named "under" one heading, or a number can't be told from another; no_claim=none beyond protects.
  test("places that no parent heading tells apart are numbered", async () => {
    const model = toolModel(
      { tool: "edit_mind", input: { part: "Notes", instruction: "Shorten it" } },
      "Which one?",
    );
    const set = await withBlocks(model, [
      heading(1, "Notes"),
      note("Note one."),
      heading(1, "Notes"),
      note("Note two."),
    ]);

    await ask(set.core, { text: "Shorten the notes", mindId: set.mind.id });

    expect(lastResult(model)).toContain(
      '"There are 2 headings called “Notes”: number 1 and number 2. Which one?"',
    );
    expect(lastResult(model)).toContain("select the one they mean in the Note");
    await expectUntouched(set, ["Notes", "Note one.", "Notes", "Note two."]);
  });

  // protects=every place is listed, however many; fails_when=a place is left out of the question; no_claim=none beyond protects.
  test("three places are all named", async () => {
    const model = toolModel(
      { tool: "edit_mind", input: { part: "## Summary", instruction: "Shorten it" } },
      "Which one?",
    );
    const set = await withBlocks(model, [
      ...[1, 2, 3].flatMap((part) => [heading(1, `Part ${part}`), heading(2, "Summary")]),
      note("Text."),
    ]);

    await ask(set.core, { text: "Shorten the summary", mindId: set.mind.id });

    expect(lastResult(model)).toContain(
      "There are 3 headings called “Summary”: under “Part 1”, under “Part 2”, and under “Part 3”. Which one?",
    );
  });

  // protects=add_to_mind on a heading name found twice adds nothing, however the call is written, and the Answer goes on to ask; fails_when=text is added after the first, or the Answer fails while its input streams in; no_claim=none beyond protects.
  test.each([
    ["in one piece", false],
    ["streamed in", true],
  ])(
    "add_to_mind after two headings called Summary adds nothing (%s)",
    async (_how, streamInput) => {
      const model = scriptedModel(
        ({ results }): ScriptedReply =>
          results.length === 0
            ? {
                calls: [
                  {
                    tool: "add_to_mind",
                    input: { after: "Summary", content: "A new line.\n\nAnother new line." },
                    streamInput,
                  },
                ],
              }
            : { text: "Which one?" },
        { generate: judgesNothing },
      );
      const set = await withBlocks(model, TWO_SUMMARIES());

      const answer = await ask(set.core, {
        text: "Add a line to the Summary",
        mindId: set.mind.id,
      });

      expect(mindCalls(answer)[0]?.status).toBe("failed");
      expect(mindCalls(answer)[0]?.mindProblem).toMatchObject({
        kind: "several-places",
        adding: true,
      });
      expect(lastResult(model)).toContain(`"${ASKS_WHICH}"`);
      expect(lastResult(model)).toContain(`as in after: "Part 1 > Summary"`);
      await expectUntouched(set, ["Part 1", "Summary", PART_1, "Part 2", "Summary", PART_2]);
    },
  );

  // protects=naming the parent heading adds at the end of that section; fails_when=the text goes after the first Summary; no_claim=none beyond protects.
  test("add_to_mind after Part 2 > Summary adds at the end of that section", async () => {
    const model = toolModel(
      { tool: "add_to_mind", input: { after: "Part 2 > Summary", content: "A new line." } },
      "Added it.",
    );
    const set = await withBlocks(model, TWO_SUMMARIES());

    await ask(set.core, { text: "Add a line to the Summary under Part 2", mindId: set.mind.id });

    await set.client.settled();
    expect(shownWithChanges(set.client)).toEqual([
      "Part 1",
      "Summary",
      PART_1,
      "Part 2",
      "Summary",
      PART_2,
      "+ A new line.",
    ]);
  });

  // protects=a paragraph named by its first words, found under two headings, is asked about like a heading, and its parent picks one; fails_when=the first paragraph is chosen without asking, or the parent doesn't pick; no_claim=none beyond protects.
  test("two paragraphs starting alike are asked about, and a parent heading picks one", async () => {
    const blocks = [
      heading(1, "Part 1"),
      note("Revenue grew in the north."),
      heading(1, "Part 2"),
      note("Revenue grew in the south."),
      note("Costs fell."),
    ];
    const asks = toolModel(
      { tool: "add_to_mind", input: { after: "Revenue grew", content: "A new line." } },
      "Which one?",
    );
    const first = await withBlocks(asks, blocks);

    await ask(first.core, {
      text: "Add a line after the revenue paragraph",
      mindId: first.mind.id,
    });

    expect(lastResult(asks)).toContain(
      '"There are 2 paragraphs starting “Revenue grew”: under “Part 1” and under “Part 2”. Which one?"',
    );
    await expectUntouched(first, [
      "Part 1",
      "Revenue grew in the north.",
      "Part 2",
      "Revenue grew in the south.",
      "Costs fell.",
    ]);

    const picks = toolModel(
      { tool: "add_to_mind", input: { after: "Part 2 > Revenue grew", content: "A new line." } },
      "Added it.",
    );
    const second = await withBlocks(picks, blocks);

    await ask(second.core, {
      text: "Add a line after the revenue paragraph",
      mindId: second.mind.id,
    });

    await second.client.settled();
    expect(shownWithChanges(second.client)).toEqual([
      "Part 1",
      "Revenue grew in the north.",
      "Part 2",
      "Revenue grew in the south.",
      "+ A new line.",
      "Costs fell.",
    ]);
  });

  // protects=a Question in Chinese is answered in Chinese's words for the places, and Chinese headings are told apart the same way; fails_when=the question is English, or the Chinese headings aren't found; no_claim=how a real model words it.
  test("Chinese headings: the question is in Chinese, and the parent heading picks one", async () => {
    const blocks = [
      heading(1, "第一部分"),
      heading(2, "摘要"),
      note("第一部分：销售 really 强劲。"),
      heading(1, "第二部分"),
      heading(2, "摘要"),
      note("第二部分：销售 really 强劲。"),
    ];
    const asks = toolModel(
      { tool: "edit_mind", input: { part: "摘要", instruction: "改短一点" } },
      "有两个。",
    );
    const first = await withBlocks(asks, blocks);

    await ask(first.core, { text: "把摘要改短一点", mindId: first.mind.id });

    expect(lastResult(asks)).toContain(
      "有 2 个标题叫“摘要”：在“第一部分”下和在“第二部分”下。要改哪一个？",
    );
    await expectUntouched(first, [
      "第一部分",
      "摘要",
      "第一部分：销售 really 强劲。",
      "第二部分",
      "摘要",
      "第二部分：销售 really 强劲。",
    ]);

    const picks = toolModel(
      { tool: "edit_mind", input: { part: "第二部分 > 摘要", instruction: "改短一点" } },
      "已改短。",
    );
    const second = await withBlocks(picks, blocks);

    await ask(second.core, { text: "把第二部分的摘要改短一点", mindId: second.mind.id });

    await second.client.settled();
    expect(shownWithChanges(second.client)).toEqual([
      "第一部分",
      "摘要",
      "第一部分：销售 really 强劲。",
      "第二部分",
      "摘要",
      "第二部分：销售 [-really -]强劲。",
    ]);
  });
});

describe("Arguments a model gets slightly wrong cost no extra step", { timeout: 30_000 }, () => {
  const SPRING = "Spring tides happen just after a new moon or a full moon.";

  // protects=cite takes its records as one record alone, or as an array written in JSON, even encoded twice, in the model's very next step; fails_when=the model has to send it again, or the Citation isn't checked; no_claim=what a real model sends.
  test.each([
    ["one record alone", (record: object) => record],
    ["an array written in JSON", (record: object) => JSON.stringify([record])],
    ["an array encoded twice", (record: object) => JSON.stringify(JSON.stringify([record]))],
  ])("cite given %s", async (_how, wrap) => {
    const model = scriptedModel(
      (call): ScriptedReply => {
        if (isCheckRun(call)) return checkReply(call, {});
        const { results } = call;
        const search = results.find((result) => result.tool === "search_documents");
        if (!search)
          return { calls: [{ tool: "search_documents", input: { query: "spring tides" } }] };
        if (!results.some((result) => result.tool === "cite")) {
          const [passage] = shownPassages(search.text);
          const record = { marker: 1, passage: passage?.id, pageFrom: 1, pageTo: 1, quote: SPRING };
          return { calls: [{ tool: "cite", input: { citations: wrap(record) } }] };
        }
        if (!results.some((result) => result.tool === "create_mind")) {
          const content = "## Tides\n\nSpring tides come at new and full moon [^1].";
          return { calls: [{ tool: "create_mind", input: { title: "Tide notes", content } }] };
        }
        return { text: "Made “Tide notes”." };
      },
      { generate: judgesNothing },
    );
    const { core, mind } = await setUp(model);
    const sources = await createSourceFolder();
    const pdf = buildPdf([{ lines: ["Spring and neap tides", SPRING] }]);
    const added = await core.addDocuments([await writeSourceFile(sources, "Tides.pdf", pdf)]);
    await waitForProcessing(
      core,
      added.documents.map((document) => document.id),
    );

    const answer = await ask(core, {
      text: "Summarise these Documents into a new note",
      mindId: mind.id,
    });

    expect(answerRequests(model)).toHaveLength(4);
    const [change] = changesIn(answer);
    const madeClient = await connectToMind(core, change?.mindId ?? "");
    expect(shownWithChanges(madeClient)).toEqual([
      "+ Tides",
      "+ Spring tides come at new and full moon ⟨found⟩.",
    ]);
  });
});

describe("An edit's reply tells the change made (#2356)", { timeout: 30_000 }, () => {
  /** A model whose edit_mind call is `asked`, and whose rewrite of the passage is `reply`. */
  const editing = (asked: string, reply: string) =>
    scriptedModel(
      (call: ModelCall): ScriptedReply => {
        if (/<passage>\n/.test(call.prompt)) return { text: `${reply}\n<why>Done.</why>` };
        return call.results.length === 0
          ? { calls: [{ tool: "edit_mind", input: { instruction: asked } }] }
          : { text: "Done." };
      },
      { generate: judgesNothing },
    );
  const APPLIES = "It applies in the Note at once";
  const item = (text: string): JSONContent => ({
    type: "bulletList",
    content: [{ type: "listItem", content: [note(text)] }],
  });
  const cell = (text: string): JSONContent => ({ type: "tableCell", content: [note(text)] });
  /** A paragraph the request leaves alone, so what goes is less than half the User's text. */
  const EN_VISIT =
    "The site visit is on Friday, the team meets at the gate at nine, and everyone brings a hard hat and boots.";
  const ZH_VISIT =
    "现场考察定在周五，团队九点在大门口集合，请提前准备好安全帽和工作靴，并带上身份证件。";
  const visit = {
    en: note(EN_VISIT),
    zh: note(ZH_VISIT),
  };

  // protects=taking sentences out of a paragraph of the User's, however much of it they are, takes out only those words, and applies at once like any small edit when they are less than half of the User's text: the sentences the change writes again stay theirs, though the paragraph reads whole once 40% of its words go; the model is told exactly the sentences that went, and of a paragraph a reply by names didn't name only that it stays as it was; first, middle and last, two at once, one holding a quote, in a list item and a table cell; English and Chinese; fails_when=the sentences written again count as taken out, so the edit waits for the User ("this rewrites most of your text"), or a kept sentence is told as left out or gone; no_claim=how a real model words its reply.
  test.each([
    {
      case: "zh, the first sentence, holding a quote",
      blocks: [note("经理说：“预算不能再增加。”我们决定推迟采购。供应商同意延期两周。"), visit.zh],
      asked: "删掉经理说的那句话。",
      reply: "¶1 我们决定推迟采购。供应商同意延期两周。",
      gone: ["经理说：“预算不能再增加。”"],
      shown: [
        "[-经理说：“预算不能再增加。”我们决定推迟采购。供应商同意延期两周。-]{+我们决定推迟采购。供应商同意延期两周。+}",
        ZH_VISIT,
      ],
      after: ["我们决定推迟采购。供应商同意延期两周。", ZH_VISIT],
    },
    {
      case: "zh, the last sentence",
      blocks: [
        note("预算已批准。测量船已预订在2026年12月2日，由海事局的两名工程师随船进行全程测量。"),
        visit.zh,
      ],
      asked: "把我笔记里关于测量船的那句话删掉。",
      reply: "¶1 预算已批准。",
      gone: ["测量船已预订在2026年12月2日，由海事局的两名工程师随船进行全程测量。"],
      shown: [
        "[-预算已批准。测量船已预订在2026年12月2日，由海事局的两名工程师随船进行全程测量。-]{+预算已批准。+}",
        ZH_VISIT,
      ],
      after: ["预算已批准。", ZH_VISIT],
    },
    {
      case: "zh, two sentences",
      blocks: [note("新办公室在西湖路。每人需自行打包桌面物品。停车卡需重新申请。"), visit.zh],
      asked: "删掉关于打包和停车卡的两句话。",
      reply: "¶1 新办公室在西湖路。",
      gone: ["每人需自行打包桌面物品。", "停车卡需重新申请。"],
      shown: [
        "[-新办公室在西湖路。每人需自行打包桌面物品。停车卡需重新申请。-]{+新办公室在西湖路。+}",
        ZH_VISIT,
      ],
      after: ["新办公室在西湖路。", ZH_VISIT],
    },
    {
      case: "en, the middle sentence",
      blocks: [
        note(
          "Pay is monthly. The survey vessel is booked for 2 December 2026 and two engineers from the harbour office will sail with it. Work starts in March.",
        ),
        visit.en,
      ],
      asked: "Delete the sentence about the survey vessel.",
      reply: "¶1 Pay is monthly. Work starts in March.",
      gone: [
        "The survey vessel is booked for 2 December 2026 and two engineers from the harbour office will sail with it.",
      ],
      shown: [
        "[-Pay is monthly. The survey vessel is booked for 2 December 2026 and two engineers from the harbour office will sail with it. Work starts in March.-]{+Pay is monthly. Work starts in March.+}",
        EN_VISIT,
      ],
      after: ["Pay is monthly. Work starts in March.", EN_VISIT],
    },
    {
      case: "en, a list item's second sentence",
      blocks: [
        item(
          "The deposit is three months' rent. It is held by the landlord and returned without interest when the lease ends.",
        ),
        visit.en,
      ],
      asked: "Delete the sentence about who holds the deposit.",
      reply: "¶1 - The deposit is three months' rent.",
      gone: ["It is held by the landlord and returned without interest when the lease ends."],
      shown: [
        "[-The deposit is three months' rent. It is held by the landlord and returned without interest when the lease ends.-]{+The deposit is three months' rent.+}",
        EN_VISIT,
      ],
      after: ["The deposit is three months' rent.", EN_VISIT],
    },
    {
      case: "zh, a table cell's sentence, quoted as taken out",
      blocks: [
        {
          type: "table",
          content: [
            { type: "tableRow", content: [cell("条款"), cell("内容")] },
            {
              type: "tableRow",
              content: [cell("租金"), cell("每月5日前支付。逾期一周后每月加收百分之二的滞纳金。")],
            },
          ],
        },
        visit.zh,
      ],
      asked: "删掉滞纳金那句。",
      reply: "<removed>逾期一周后每月加收百分之二的滞纳金。</removed>",
      gone: ["逾期一周后每月加收百分之二的滞纳金。"],
      shown: [
        "条款",
        "内容",
        "租金",
        "每月5日前支付。[-逾期一周后每月加收百分之二的滞纳金。-]",
        ZH_VISIT,
      ],
      after: ["条款", "内容", "租金", "每月5日前支付。", ZH_VISIT],
    },
  ])("a sentence taken out applies at once and is told alone: $case", async (each) => {
    const model = editing(each.asked, each.reply);
    const { core, mind, client } = await setUp(model);
    writeMind(client, each.blocks);
    await client.settled();
    const kept = shownWithChanges(client)
      .join(" ")
      .split(/(?<=[.。]["”]|[.。](?!["”]))\s*/u)
      .filter((sentence) => sentence !== "" && !each.gone.includes(sentence));

    await ask(core, { text: each.asked, mindId: mind.id });
    await client.settled();

    const told = lastResult(model);
    expect(told).toContain(APPLIES);
    expect(told).not.toContain("waits there for them");
    expect(told).not.toContain("still in the text");
    for (const sentence of each.gone) expect(told).toContain(`“${sentence}”`);
    const around = each.blocks.includes(visit.en) ? EN_VISIT : ZH_VISIT;
    for (const sentence of kept.filter((each) => each !== around))
      expect(told).not.toContain(`“${sentence}”`);
    // The paragraph a reply by names didn't name is told as it was, never as left out (#2356).
    expect(told.includes(`What the rewrite didn't name stays as it was: “${around}”`)).toBe(
      each.reply.startsWith("¶"),
    );
    expect(shownWithChanges(client)).toEqual(each.shown);
    await resolveChanges(client, "accept");
    expect(shownWithChanges(client)).toEqual(each.after);
  });

  const BUDGET = {
    en: "The committee approved the budget on Tuesday. Catering costs about four hundred pounds. Volunteers need to arrive early to set out chairs.",
    zh: "委员会周二批准了预算。餐饮费用大约四百英镑。志愿者需要提前到场摆放椅子。",
  };

  // protects=a word reworded beside a sentence cut changes a third of the paragraph's words, so it reads word by word and applies at once, in Chinese as in English, though only a few characters (了预算) stand between the two changes (#2356); alone in the Note or beside another paragraph; fails_when=the cut counts as reworded, so the paragraph reads whole and the change waits for the User; no_claim=how a real model words its reply.
  test.each([
    { case: "en, alone", lines: [BUDGET.en], language: "en" },
    { case: "en, beside a paragraph", lines: [BUDGET.en, "Pay is paid monthly."], language: "en" },
    { case: "zh, alone", lines: [BUDGET.zh], language: "zh" },
    { case: "zh, beside a paragraph", lines: [BUDGET.zh, "工资按月发放。"], language: "zh" },
  ] as const)("a reword and a sentence cut apply at once: $case", async (each) => {
    const asked =
      each.language === "en"
        ? "Change approved to signed off and delete the catering sentence."
        : "把批准改成通过，删掉餐饮那句。";
    const after =
      each.language === "en"
        ? "The committee signed off the budget on Tuesday. Volunteers need to arrive early to set out chairs."
        : "委员会周二通过了预算。志愿者需要提前到场摆放椅子。";
    const shown =
      each.language === "en"
        ? "The committee [-approved -]{+signed off +}the budget on Tuesday[-. Catering costs about four hundred pounds-]. Volunteers need to arrive early to set out chairs."
        : "委员会周二[-批准了预算。餐饮费用大约四百英镑-]{+通过了预算+}。志愿者需要提前到场摆放椅子。";
    const model = editing(asked, `¶1 ${after}`);
    const { core, mind, client } = await setUp(model);
    writeMind(
      client,
      each.lines.map((line) => note(line)),
    );
    await client.settled();

    await ask(core, { text: asked, mindId: mind.id });
    await client.settled();

    expect(lastResult(model)).toContain(APPLIES);
    expect(lastResult(model)).not.toContain("waits there for them");
    expect(shownWithChanges(client)).toEqual([shown, ...each.lines.slice(1)]);
    await resolveChanges(client, "accept");
    expect(shownWithChanges(client)).toEqual([after, ...each.lines.slice(1)]);
  });

  // protects=how much of the User's text a change takes out is what it doesn't write back, however the paragraph reads: a paragraph that reads whole, struck and written again, but keeps most of its words applies at once ("Make my note shorter."); English and Chinese; fails_when=the words it writes again count as taken out, so the change waits for the User; no_claim=how a real model words its reply.
  test.each([
    {
      case: "en, a shortening",
      asked: "Make my note shorter.",
      lines: [
        "Sales grew twelve percent this quarter, mostly from new customers in the east, and most customers are happy with delivery.",
        "Next quarter we open two sales points in the south.",
      ],
      after: "Sales grew twelve percent this quarter, mostly from new eastern customers.",
    },
    {
      case: "zh, a shortening",
      asked: "把我的笔记写短一点。",
      lines: [
        "本季度销售额增长了百分之十二，主要来自华东地区的新客户，大部分客户对交付速度表示满意。",
        "下季度我们计划在华南开设两个销售点。",
      ],
      after: "本季度销售额增长了百分之十二，主要来自华东新客户。",
    },
  ])(
    "a paragraph that reads whole but keeps most of its words applies at once: $case",
    async (each) => {
      const model = editing(each.asked, `¶1 ${each.after}`);
      const { core, mind, client } = await setUp(model);
      writeMind(
        client,
        each.lines.map((line) => note(line)),
      );
      await client.settled();

      await ask(core, { text: each.asked, mindId: mind.id });
      await client.settled();

      expect(lastResult(model)).toContain(APPLIES);
      expect(lastResult(model)).not.toContain("waits there for them");
      expect(shownWithChanges(client)).toEqual([
        `[-${each.lines[0]}-]{+${each.after}+}`,
        ...each.lines.slice(1),
      ]);
      await resolveChanges(client, "accept");
      expect(shownWithChanges(client)).toEqual([each.after, ...each.lines.slice(1)]);
    },
  );

  // protects=what decides that a change waits is the share of the User's words it takes out and doesn't write back, more than half, on both sides of the line: words reworded with a sentence cut, beside another paragraph (applies) or as the Note's only one (waits), and words reworded across a few kept words that the change strikes and writes again ("at", "and"; 点到) (#2356); English and Chinese; fails_when=the words written again, or the spaces and marks of the text, count toward the share, or a change that takes out more than half applies at once; no_claim=how a real model words its reply.
  test.each([
    {
      case: "en, two words reworded and a sentence cut, beside a paragraph",
      lines: [BUDGET.en, EN_VISIT],
      after: "The board approved its budget on Tuesday. Catering costs about four hundred pounds.",
      share: 0.27,
    },
    {
      case: "en, three words reworded and a sentence cut, as the Note's only paragraph",
      lines: [BUDGET.en],
      after: "The board approved its funds on Tuesday. Catering costs about four hundred pounds.",
      share: 0.52,
    },
    {
      case: "zh, two words reworded and a sentence cut, beside a paragraph",
      lines: [BUDGET.zh, ZH_VISIT],
      after: "理事会周二批准了经费。餐饮费用大约四百英镑。",
      share: 0.24,
    },
    {
      case: "zh, the same as the Note's only paragraph",
      lines: [BUDGET.zh],
      after: "理事会周二批准了经费。餐饮费用大约四百英镑。",
      share: 0.52,
    },
    {
      case: "en, four words reworded across kept ones",
      lines: ["The office opens at nine and shuts at five on weekdays."],
      after: "The office starts at eight and closes at four on weekdays.",
      share: 0.41,
    },
    {
      case: "en, four words reworded across kept ones, more of the line",
      lines: ["It opens at nine and shuts at five daily."],
      after: "It starts at eight and closes at four daily.",
      share: 0.56,
    },
    {
      case: "en, four words reworded across kept ones, a little under half of the line",
      lines: ["It opens at nine and shuts at five on weekdays."],
      after: "It starts at eight and closes at four on weekdays.",
      share: 0.49,
    },
    {
      case: "zh, four words reworded across kept ones",
      lines: ["办公室上午九点到下午五点开放。"],
      after: "办公室早上八点到晚上四点开放。",
      share: 0.43,
    },
    {
      case: "zh, four words reworded across kept ones, half of the line",
      lines: ["上午九点到下午五点都开放。"],
      after: "早上八点到晚上四点都开放。",
      share: 0.5,
    },
    {
      case: "zh, four words reworded across kept ones, more of the line",
      lines: ["上午九点到下午五点开放。"],
      after: "早上八点到晚上四点开放。",
      share: 0.55,
    },
  ])("a change waits when it takes out more than half of the User's text: $case", async (each) => {
    const asked = "Tidy my note.";
    const model = editing(asked, `¶1 ${each.after}`);
    const { core, mind, client } = await setUp(model);
    writeMind(
      client,
      each.lines.map((line) => note(line)),
    );
    await client.settled();

    const answer = await ask(core, { text: asked, mindId: mind.id });
    await client.settled();

    const requests = new Set(changesIn(answer).map((change) => change.request));
    expect(ownTextRemoved(client.blocks, requests)).toBeCloseTo(each.share, 2);
    const waits = each.share > 0.5;
    expect(lastResult(model)).toContain(waits ? "waits there for them" : APPLIES);
    expect(lastResult(model)).not.toContain(waits ? APPLIES : "waits there for them");
    await resolveChanges(client, "accept");
    expect(shownWithChanges(client)).toEqual([each.after, ...each.lines.slice(1)]);
  });

  const TIDES = {
    en: "The tides here rise twice a day. Boats leave at high water. The harbour office posts the times each week. Fishermen check them on Mondays. The ferry follows its own timetable.",
    zh: "这里的潮水每天涨两次。船在涨潮时出港。港务办公室每周公布时间。渔民每周一查看。渡轮另有时刻表。",
  };

  // protects=a change that takes out most of the User's text, without writing it back, still waits for them (#880): a paragraph cut to one sentence of five, alone or as most of the Note, and a paragraph rewritten in other words (each word swapped for another, about something else, or sharing only small words such as "the" and 的); English and Chinese; fails_when=what a change takes out is counted by how much shorter it makes the text, so a rewrite in other words of about the same length applies at once; no_claim=how a real model words its reply.
  test.each([
    {
      case: "en, cut to one sentence of five",
      lines: [TIDES.en],
      after: "The tides here rise twice a day.",
    },
    {
      case: "zh, cut to one sentence of five",
      lines: [TIDES.zh],
      after: "这里的潮水每天涨两次。",
    },
    {
      case: "en, most of the Note cut to its first sentence",
      lines: [TIDES.en, "Fees are per night."],
      after: "The tides here rise twice a day.",
    },
    {
      case: "zh, most of the Note cut to its first sentence",
      lines: [TIDES.zh, "费用按夜收取。"],
      after: "这里的潮水每天涨两次。",
    },
    {
      case: "en, each word swapped for another",
      lines: ["Our staff finished the yearly audit early and found every account in order."],
      after: "The team completed the annual review ahead of time and saw all books were correct.",
    },
    {
      case: "zh, each word swapped for another",
      lines: ["员工提前完成了年度审计，发现所有账目都没有问题。"],
      after: "团队提早做完了全年核查，看到全部账本均无差错。",
    },
    {
      case: "en, about something else",
      lines: ["Pay is monthly and the post is senior."],
      after: "Gulls wheel over the harbour wall at dusk.",
    },
    {
      case: "zh, about something else",
      lines: ["工资按月发放，这个职位是高级岗位。"],
      after: "黄昏时海鸥在港口的墙上盘旋。",
    },
    {
      case: "en, sharing only small words",
      lines: ["The board met on Monday and the budget was approved by the members of the club."],
      after: "The storm hit on Friday and the boats were kept in by the keepers of the port.",
    },
    {
      case: "zh, sharing only small words",
      lines: ["我们的预算在周一的会议上被理事们批准了。"],
      after: "我们的渔船在周五的风暴里被港口留下了。",
    },
  ])("a change that takes out most of the User's text still waits: $case", async (each) => {
    const asked = "Rewrite my note.";
    const model = editing(asked, `¶1 ${each.after}`);
    const { core, mind, client } = await setUp(model);
    writeMind(
      client,
      each.lines.map((line) => note(line)),
    );
    await client.settled();

    await ask(core, { text: asked, mindId: mind.id });
    await client.settled();

    expect(lastResult(model)).toContain("waits there for them");
    expect(lastResult(model)).not.toContain(APPLIES);
    await resolveChanges(client, "reject");
    expect(shownWithChanges(client)).toEqual(each.lines);
  });

  // protects=a reply that rewrites one paragraph of a Note by name, or only quotes what goes, is told the change made, and of a paragraph a reply by names didn't name only that it stays as it was, never that it was left out, so its reply can't call the result contradictory ("Make my note shorter."); English and Chinese; fails_when=sentences the reply didn't write are told as left out but still there beside the ones that went; no_claim=how a real model words its reply.
  test.each([
    {
      asked: "Make my note shorter.",
      lines: [
        "Sales grew twelve percent this quarter, mostly from new customers in the east, and most customers are happy with delivery.",
        "Next quarter we open two sales points in the south.",
      ],
      reply: "¶1 Sales grew twelve percent this quarter, mostly from new eastern customers.",
    },
    {
      asked: "把我的笔记写短一点。",
      lines: [
        "本季度销售额增长了百分之十二。增长主要来自华东地区的新客户。大部分客户对交付速度表示满意。",
        "下季度我们计划在华南开设两个销售点。",
      ],
      reply: "¶1 本季度销售额增长了百分之十二。增长主要来自华东地区的新客户。",
    },
    {
      asked: "Delete the sentence about delivery.",
      lines: [
        "Sales grew twelve percent this quarter. Most customers are happy with delivery.",
        "Next quarter we open two sales points in the south.",
      ],
      reply: "<removed>Most customers are happy with delivery.</removed>",
    },
  ])("the reply is told only the change made: $asked", async ({ asked, lines, reply }) => {
    const model = editing(asked, reply);
    const { core, mind, client } = await setUp(model);
    writeMind(
      client,
      lines.map((line) => note(line)),
    );
    await client.settled();

    await ask(core, { text: asked, mindId: mind.id });
    await client.settled();

    const told = lastResult(model);
    expect(told).toContain(APPLIES);
    expect(told).not.toContain("still in the text");
    expect(told.includes(`What the rewrite didn't name stays as it was: “${lines[1]}”`)).toBe(
      reply.startsWith("¶"),
    );
    expect(told).not.toContain(`taken out whole (“${lines[1]}”`);
    expect(told).toContain("What it does to the User's sentences there");
  });

  // protects=a reply written without names that leaves a whole paragraph out is still told that paragraph stayed, as the edit counts it left out and kept (#2180); fails_when=the model isn't told, or is told it went; no_claim=how a real model words its reply.
  test("a paragraph a reply without names leaves out is told as still there", async () => {
    const lines = [
      "Pay is monthly and the post is senior.",
      "Work is full time, Monday to Friday.",
    ];
    const model = editing("Make it shorter", "Pay is monthly, and the post is senior.");
    const { core, mind, client } = await setUp(model);
    writeMind(
      client,
      lines.map((line) => note(line)),
    );
    await client.settled();

    await ask(core, { text: "Make it shorter", mindId: mind.id });
    await client.settled();

    const told = lastResult(model);
    expect(told).toContain(
      `they are still in the text, as it didn't mark them as taken out: “${lines[1]}”`,
    );
    expect(told).not.toContain(`taken out whole (“${lines[1]}”`);
  });

  // protects=a reply without names that rewrites one paragraph and quotes a sentence out of another is told that sentence went and that the paragraph it never spoke of stayed, but nothing of the paragraph it quoted from as left out, which would read as contradicting the quote (#2356); English and Chinese; fails_when=the rest of the paragraph it quoted from is told as left out and still there; no_claim=how a real model words its reply.
  test.each([
    {
      asked: "Rent is 1,250 now, and drop the garage sentence.",
      lines: [
        "Rent is 1,200 a month.",
        "Parking is 100 a month. The space is in the north garage.",
        "Water is 30 a month.",
      ],
      reply:
        "Rent is 1,250 a month, due on the first.\n\n<removed>The space is in the north garage.</removed>",
      gone: "The space is in the north garage.",
      rest: "Parking is 100 a month.",
    },
    {
      asked: "房租改成1250元，删掉车位那句。",
      lines: ["房租每月1200元。", "停车每月100元。车位在北区车库。", "水费每月30元。"],
      reply: "房租每月1250元，月初交。\n\n<removed>车位在北区车库。</removed>",
      gone: "车位在北区车库。",
      rest: "停车每月100元。",
    },
  ])("a paragraph a quote took words from is not told as left out: $asked", async (each) => {
    const model = editing(each.asked, each.reply);
    const { core, mind, client } = await setUp(model);
    writeMind(
      client,
      each.lines.map((line) => note(line)),
    );
    await client.settled();

    await ask(core, { text: each.asked, mindId: mind.id });
    await client.settled();

    const told = lastResult(model);
    expect(told).toContain(`“${each.gone}”`);
    expect(told).toContain(
      `they are still in the text, as it didn't mark them as taken out: “${each.lines[2]}”`,
    );
    expect(told).not.toContain(`“${each.rest}”`);
  });

  // protects=a reply by names that doesn't name a paragraph the User asked to delete is told, in one neutral line, that what it didn't name stays as it was, so the Answer can't say that paragraph went (#2356); English and Chinese; fails_when=the model isn't told the paragraph stayed, or is told in the "left out" words the walk's reply called contradictory; no_claim=how a real model words its reply.
  test.each([
    {
      asked: "Delete the paragraph about working hours and say pay is paid monthly.",
      lines: ["Pay is monthly.", "Work is full time, Monday to Friday."],
      reply: "¶1 Pay is paid monthly.",
      now: "Pay is paid monthly.",
    },
    {
      asked: "删掉工时那段，并把薪酬改成每月支付。",
      lines: ["薪酬按月发放。", "工作为全职，周一至周五。"],
      reply: "¶1 薪酬每月支付。",
      now: "薪酬每月支付。",
    },
  ])("a reply by names is told that what it didn't name stays as it was: $asked", async (each) => {
    const model = editing(each.asked, each.reply);
    const { core, mind, client } = await setUp(model);
    writeMind(
      client,
      each.lines.map((line) => note(line)),
    );
    await client.settled();

    await ask(core, { text: each.asked, mindId: mind.id });
    await client.settled();

    const told = lastResult(model);
    expect(told).toContain(`What the rewrite didn't name stays as it was: “${each.lines[1]}”`);
    expect(told).not.toContain("left these sentences out");
    await resolveChanges(client, "accept");
    expect(shownWithChanges(client)).toEqual([each.now, each.lines[1]]);
  });

  // protects=through the assistant too, a new line of a reply without names on the pattern of the Note's lines is added, and every line of the User's stays, also when it has the same amount as one of them, or differs from one only in its numbers (#2356, part 4 of #2333); Chinese and English; fails_when=the water line is written over; no_claim=how often a model leaves its names out.
  test.each([
    {
      asked: "在停车后面加一行网费，每月40元。",
      lines: ["房租每月1200元。", "停车每月100元。", "水费每月30元。"],
      reply: "停车每月100元。\n\n网费每月40元。",
      added: "网费每月40元。",
    },
    {
      asked: "在停车后面加一行网费，每月40元。",
      lines: ["房租每月1200元。", "停车每月100元。", "水费每月30元。"],
      reply: "网费每月40元。",
      added: null,
    },
    {
      asked: "Add internet after parking, 40 a month.",
      lines: ["Rent is 1,200 a month.", "Parking is 100 a month.", "Water is 30 a month."],
      reply: "Parking is 100 a month.\n\nInternet is 40 a month.",
      added: "Internet is 40 a month.",
    },
    {
      asked: "Add internet after parking, 30 a month.",
      lines: ["Rent is 1,200 a month.", "Parking is 100 a month.", "Water is 30 a month."],
      reply: "Parking is 100 a month.\n\nInternet is 30 a month.",
      added: "Internet is 30 a month.",
    },
    {
      asked: "在停车后面加一行网费，每月30元。",
      lines: ["房租每月1200元。", "停车每月100元。", "水费每月30元。"],
      reply: "停车每月100元。\n\n网费每月30元。",
      added: "网费每月30元。",
    },
    {
      asked: "Add 2026 at 1.4m.",
      lines: ["2024 revenue was 1.2m.", "2025 revenue was 1.4m.", "2027 revenue will be 1.8m."],
      reply: "2024 revenue was 1.2m.\n\n2026 revenue was 1.4m.",
      added: "2026 revenue was 1.4m.",
    },
    {
      asked: "加上103房间，已订。",
      lines: ["101房间空着。", "102房间已订。", "104房间空着。"],
      reply: "101房间空着。\n\n103房间已订。",
      added: "103房间已订。",
    },
  ])(
    "a new line on the pattern of the others is added through the assistant: $reply",
    async (each) => {
      const model = editing(each.asked, each.reply);
      const { core, mind, client } = await setUp(model);
      writeMind(
        client,
        each.lines.map((line) => note(line)),
      );
      await client.settled();

      await ask(core, { text: each.asked, mindId: mind.id });
      await client.settled();
      await resolveChanges(client, "accept");

      expect(shownWithChanges(client)).toEqual(
        each.added === null ? each.lines : expect.arrayContaining([...each.lines, each.added]),
      );
    },
  );
});

describe("Held-out shapes for when an edit waits (#2356), written before any run", {
  timeout: 30_000,
}, () => {
  const editing = (asked: string, reply: string) =>
    scriptedModel(
      (call: ModelCall): ScriptedReply => {
        if (/<passage>\n/.test(call.prompt)) return { text: `${reply}\n<why>Done.</why>` };
        return call.results.length === 0
          ? { calls: [{ tool: "edit_mind", input: { instruction: asked } }] }
          : { text: "Done." };
      },
      { generate: judgesNothing },
    );
  const APPLIES = "It applies in the Note at once";
  const WAITS = "waits there for them";
  const TRIP = {
    en: [
      "Lunch is at one. The coach back to town leaves the car park at half past five.",
      "Bring a packed lunch, a warm coat and sturdy shoes for the hill path.",
    ],
    zh: [
      "午饭一点开始。回城的大巴五点半从停车场准时出发。",
      "请带上午饭、厚外套和适合走山路的鞋子。",
    ],
  };
  const BOATHOUSE = {
    en: [
      "Our volunteers repainted the old boathouse during the long weekend.",
      "Tea and cake are served in the clubhouse.",
    ],
    zh: ["志愿者们在长周末把旧船屋重新粉刷了一遍。", "活动结束后在会所提供茶点。"],
  };

  // protects=whether an edit waits is the share of the User's words it takes out and doesn't write back, the same in English and Chinese: a sentence cut from a paragraph beside another applies at once, the same cut as the Note's only paragraph waits, and a rewrite in other words of most of the Note waits though another paragraph stays; fails_when=the words a paragraph written anew keeps, or its spaces, count as taken out, or a rewrite in other words applies at once; no_claim=how a real model words its reply.
  test.each([
    {
      case: "en, a sentence cut, beside a paragraph",
      lines: TRIP.en,
      reply: "¶1 Lunch is at one.",
      waits: false,
    },
    {
      case: "zh, a sentence cut, beside a paragraph",
      lines: TRIP.zh,
      reply: "¶1 午饭一点开始。",
      waits: false,
    },
    {
      case: "en, the same cut as the Note's only paragraph",
      lines: TRIP.en.slice(0, 1),
      reply: "¶1 Lunch is at one.",
      waits: true,
    },
    {
      case: "zh, the same cut as the Note's only paragraph",
      lines: TRIP.zh.slice(0, 1),
      reply: "¶1 午饭一点开始。",
      waits: true,
    },
    {
      case: "en, most of the Note in other words",
      lines: BOATHOUSE.en,
      reply: "¶1 Several helpers refreshed that ancient shed across three holidays.",
      waits: true,
    },
    {
      case: "zh, most of the Note in other words",
      lines: BOATHOUSE.zh,
      reply: "¶1 几位帮手利用三天假期翻新那座老棚子。",
      waits: true,
    },
  ])("held out: $case", async (each) => {
    const asked = "Tidy my note.";
    const model = editing(asked, each.reply);
    const { core, mind, client } = await setUp(model);
    writeMind(
      client,
      each.lines.map((line) => note(line)),
    );
    await client.settled();

    await ask(core, { text: asked, mindId: mind.id });
    await client.settled();

    expect(lastResult(model)).toContain(each.waits ? WAITS : APPLIES);
    expect(lastResult(model)).not.toContain(each.waits ? APPLIES : WAITS);
    await resolveChanges(client, "accept");
    expect(shownWithChanges(client)).toEqual([each.reply.slice(3), ...each.lines.slice(1)]);
  });

  // protects=a paragraph the User asked to delete goes as a whole Block, counted in its words like any other text: one just under or at half of the User's words applies at once, and one beside a paragraph mostly of numbers and marks, which have few words, waits (fails closed); English and Chinese; fails_when=a whole Block that goes counts its spaces and marks, so a removal under half waits, or a removal of most of the User's words applies at once; no_claim=how a real model quotes it.
  test.each([
    {
      case: "en, just under half",
      lines: [
        "The boat leaves at nine and returns at five each day.",
        "Bring a warm coat and gloves for the windy deck.",
      ],
      waits: false,
    },
    {
      case: "zh, half",
      lines: ["游船每天九点出发，五点返回。", "请带上外套、手套、围巾和帽子。"],
      waits: false,
    },
    {
      case: "en, beside a paragraph of numbers and marks",
      lines: ["Rooms: 1-A, 2-B, 3-C, 4-D, 5-E, 6-F.", "Ask at the front desk for keys."],
      waits: true,
    },
    {
      case: "zh, beside a paragraph of numbers and marks",
      lines: ["房间：1-A、2-B、3-C、4-D、5-E、6-F。", "请到一楼前台领取房间钥匙和早餐券。"],
      waits: true,
    },
  ])("held out, a second paragraph deleted: $case", async (each) => {
    const asked = "Delete the second paragraph.";
    const model = editing(asked, `<removed>${each.lines[1]}</removed>`);
    const { core, mind, client } = await setUp(model);
    writeMind(
      client,
      each.lines.map((line) => note(line)),
    );
    await client.settled();

    await ask(core, { text: asked, mindId: mind.id });
    await client.settled();

    expect(lastResult(model)).toContain(each.waits ? WAITS : APPLIES);
    expect(lastResult(model)).not.toContain(each.waits ? APPLIES : WAITS);
    expect(shownWithChanges(client)).toEqual([each.lines[0], `- ${each.lines[1]}`]);
    await resolveChanges(client, "accept");
    expect(shownWithChanges(client)).toEqual([each.lines[0]]);
  });

  // protects=through the assistant too, a reply without names that repeats the lines on both sides of one of the User's lines takes that line's place only with a new line saying more than half of its own words; any other is added and the User's line stays; just over and at half, English and Chinese; fails_when=the User's line is written over by a line that doesn't clearly rewrite it, or a rewrite saying most of its words is added beside it; no_claim=what a real model writes.
  test.each(BETWEEN_KEPT_LINES)("held out, between two kept lines: $case", async (each) => {
    const lines = BETWEEN_KEPT[each.language];
    const [first = "", old = "", last = ""] = lines;
    const asked = "Tidy my note.";
    const model = editing(asked, [first, each.line, last].join("\n\n"));
    const { core, mind, client } = await setUp(model);
    writeMind(
      client,
      lines.map((line) => note(line)),
    );
    await client.settled();

    await ask(core, { text: asked, mindId: mind.id });
    await client.settled();
    await resolveChanges(client, "accept");

    const after = shownWithChanges(client);
    if (each.takes) expect(after).toEqual([first, each.line, last]);
    else {
      expect(after).toEqual(expect.arrayContaining([first, old, each.line, last]));
      expect(after).toHaveLength(4);
    }
  });
});

describe("A line a reply without names adds beside one of the User's is said to be added (#2356)", {
  timeout: 30_000,
}, () => {
  const editing = (asked: string, reply: string) =>
    scriptedModel(
      (call: ModelCall): ScriptedReply => {
        if (/<passage>\n/.test(call.prompt)) return { text: `${reply}\n<why>Done.</why>` };
        return call.results.length === 0
          ? { calls: [{ tool: "edit_mind", input: { instruction: asked } }] }
          : { text: "Done." };
      },
      { generate: judgesNothing },
    );
  const ROOMS = [
    "Room 101 is booked for Monday.",
    "Room 102 is booked for Tuesday.",
    "Room 105 is free all week.",
  ];
  const FEES = ["房租每月1200元。", "停车每月100元。", "水费每月30元。"];

  // protects=a reply without names that changes only a line's numbers adds the new line beside the User's, which stays, and everything said of it says a paragraph was added, never changed: the tool's result the model reads, the line on the Answer's card and the one over the Note, in English and Chinese; a line with words added to it changes that line and says so; fails_when=an added line is told or shown as a change, edit, replacement or a whole Note written, or the User's line is written over; no_claim=how a real model words its reply.
  test.each([
    {
      case: "en, a room number",
      language: "en",
      lines: ROOMS,
      reply: [ROOMS[0], "Room 103 is booked for Tuesday.", ROOMS[2]],
      after: [ROOMS[0], "Room 103 is booked for Tuesday.", ROOMS[1], ROOMS[2]],
      told: "Added 1 paragraph to “Q3 review”",
      card: "Added 1 paragraph to “Q3 review”",
      line: "Added 1 paragraph",
    },
    {
      case: "zh, a parking fee",
      language: "zh-CN",
      lines: FEES,
      reply: [FEES[0], "停车每月120元。", FEES[2]],
      after: [FEES[0], "停车每月120元。", FEES[1], FEES[2]],
      told: "Added 1 paragraph to “Q3 review”",
      card: "在“Q3 review”中添加了 1 个段落",
      line: "添加了 1 个段落",
    },
    {
      case: "en, words added to the room line",
      language: "en",
      lines: ROOMS,
      reply: [ROOMS[0], "Room 102 is booked for Tuesday and Wednesday.", ROOMS[2]],
      after: [ROOMS[0], "Room 102 is booked for Tuesday and Wednesday.", ROOMS[2]],
      told: "Changed 1 place in “Q3 review”",
      card: "Changed 1 paragraph in “Q3 review”",
      line: "Changed 1 paragraph",
    },
    {
      case: "zh, words added to the parking line",
      language: "zh-CN",
      lines: FEES,
      reply: [FEES[0], "停车每月100元，月底前交。", FEES[2]],
      after: [FEES[0], "停车每月100元，月底前交。", FEES[2]],
      told: "Changed 1 place in “Q3 review”",
      card: "已修改“Q3 review”中的 1 个段落",
      line: "修改了 1 个段落",
    },
  ] as const)("$case", async (each) => {
    const asked = "Tidy my note.";
    const model = editing(asked, each.reply.join("\n\n"));
    const { core, mind, client } = await setUp(model);
    writeMind(
      client,
      each.lines.map((line) => note(line)),
    );
    await client.settled();

    const answer = await ask(core, { text: asked, mindId: mind.id });
    await client.settled();

    const told = lastResult(model);
    expect(told).toContain(each.told);
    if (each.after.length > each.lines.length) {
      expect(told).not.toMatch(/\b(changed|edited|replaced)\b/i);
    }
    const t = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
      translate(each.language, key, params);
    const [row] = changedMinds(answer);
    if (!row) throw new Error("The Answer changed no Note.");
    expect(appliedFact(t, row, "Q3 review")).toBe(each.card);
    expect(changeFact(t, row, null)).toBe(each.line);
    await resolveChanges(client, "accept");
    expect(shownWithChanges(client)).toEqual(each.after);
  });

  // protects=a reply without names that changes only the first line's amount adds it beside the User's line, which stays, and says a paragraph was written (#2356); English; fails_when=the rent line is written over, or the change is told as changed; no_claim=how a real model words its reply.
  test("a rent with only its amount changed is added beside the User's, which stays", async () => {
    const lines = ["Rent is 1,200 a month.", "Parking is 100 a month.", "Water is 30 a month."];
    const asked = "Rent is 1,300 now.";
    const model = editing(asked, ["Rent is 1,300 a month.", lines[1], lines[2]].join("\n\n"));
    const { core, mind, client } = await setUp(model);
    writeMind(
      client,
      lines.map((line) => note(line)),
    );
    await client.settled();

    await ask(core, { text: asked, mindId: mind.id });
    await client.settled();

    expect(lastResult(model)).toContain("Added 1 paragraph to “Q3 review”");
    await resolveChanges(client, "accept");
    const after = shownWithChanges(client);
    expect(after).toEqual(expect.arrayContaining([...lines, "Rent is 1,300 a month."]));
    expect(after).toHaveLength(4);
  });
});

describe("The reporter's request ends with one parking sentence gone (#2322)", {
  timeout: 30_000,
}, () => {
  /** A model whose edit_mind call is `asked`, whose rewrite is `reply`, and whose Answer says `said`. */
  const removing = (asked: string, reply: string, said: string) =>
    scriptedModel(
      (call: ModelCall): ScriptedReply => {
        if (/<passage>\n/.test(call.prompt))
          return { text: `${reply}\n<why>Removed one sentence.</why>` };
        return call.results.length === 0
          ? { calls: [{ tool: "edit_mind", input: { instruction: asked } }] }
          : { text: said };
      },
      { generate: judgesNothing },
    );
  const sentences = (text: string) =>
    text.split(/(?<=[.!?。！？])\s*/u).filter((each) => each.trim() !== "");

  // protects=the reporter's request over a short memo, in Chinese as in English: the Answer ends, its reply shows the one sentence taken out, and the parking paragraph is exactly the other two sentences, still there word for word; fails_when=the Answer doesn't end, the sentence stays, another sentence goes, or the other paragraph changes; no_claim=how a real model words its reply.
  test.each([
    {
      case: "zh, the reporter's request",
      asked: "从停车位那一段删掉一句话。",
      lines: [
        "工资按月支付。",
        "停车位：承租方可使用地下停车位 6 个。每个车位每月 800 元。车位由出租方分配。",
      ],
      reply: "¶2 停车位：承租方可使用地下停车位 6 个。每个车位每月 800 元。",
      removed: "车位由出租方分配。",
      kept: ["承租方可使用地下停车位 6 个。", "每个车位每月 800 元。"],
      said: "已删掉「车位由出租方分配。」这一句，其余两句保持不变。",
    },
    {
      case: "en, the counterpart",
      asked: "Delete one sentence from the Parking paragraph.",
      lines: [
        "Pay is monthly.",
        "Parking: the tenant may use six underground spaces. Each costs 800 a month. Spaces are allocated by the landlord.",
      ],
      reply: "¶2 Parking: the tenant may use six underground spaces. Each costs 800 a month.",
      removed: "Spaces are allocated by the landlord.",
      kept: ["the tenant may use six underground spaces.", "Each costs 800 a month."],
      said: 'Removed "Spaces are allocated by the landlord." from the Parking paragraph; the other two sentences are unchanged.',
    },
  ] as const)("$case", async (each) => {
    const model = removing(each.asked, each.reply, each.said);
    const { core, mind, client } = await setUp(model);
    writeMind(
      client,
      each.lines.map((line) => note(line)),
    );
    await client.settled();
    expect(sentences(each.lines[1])).toHaveLength(3);

    const answer = await ask(core, { text: each.asked, mindId: mind.id });
    await client.settled();

    expect(lastResult(model)).toContain("It applies in the Note at once");
    expect(answer.text).toContain(each.removed);
    await resolveChanges(client, "accept");
    const shown = shownWithChanges(client);
    expect(shown).toEqual([each.lines[0], each.reply.replace(/^¶2 /, "")]);
    const parking = shown[1] ?? "";
    expect(parking).not.toContain(each.removed);
    for (const kept of each.kept) expect(parking).toContain(kept);
    expect(sentences(parking)).toHaveLength(2);
  });
});
