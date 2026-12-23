/**
 * A file the User checked before that holds at least a third of the text being checked doesn't count
 * as evidence (#5011): an earlier draft says again what the new one got wrong. It may be a source
 * too, last quarter's report on the same template, so it is named with Count it.
 */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, expect, test } from "vitest";
import { ALL_SHARED_ID, type Core, type Document } from "../../src/core";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel, isCheckRun } from "../helpers/checks";
import { shownPassages } from "../helpers/citations";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, waitForDocuments } from "../helpers/documents";
import { appResult, checkFile, connectToFileCheck } from "../helpers/fileChecks";
import { connectToMind } from "../helpers/mindClient";
import { readMind, writeMind } from "../helpers/minds";
import { type ModelCall, scriptedModels } from "../helpers/models";
import { agreement, firstClauses, type Language } from "../helpers/sameTextAgreements";
import { copyPairs, type FixtureFile, wordOf } from "../helpers/sameTextFiles";
import { importWordBytes } from "../helpers/wordMinds";

const LANGUAGES: readonly Language[] = ["en", "zh"];
const DRAFT = "a draft with a third of its clauses changed";
const TEMPLATE = "two files from one template";
const REPLY = "a reply quoting two paragraphs";

const IN_DISPUTE = {
  en: "If the Client disputes an invoice in good faith, it shall tell the Supplier within ten Business Days and pay the part that is not in dispute.",
  zh: "甲方对发票有异议的，应当在十个工作日内书面告知乙方，并支付无异议的部分。",
} as const;

const pairOf = (language: Language, name: string) => {
  const found = copyPairs(language).find((pair) => pair.pair === name);
  if (!found) throw new Error(`No pair ${name}.`);
  return found;
};

async function add(core: Core, files: readonly FixtureFile[]): Promise<Document[]> {
  const folder = await createSourceFolder();
  const paths: string[] = [];
  for (const file of files) {
    const path = join(folder, file.name);
    await writeFile(path, file.bytes);
    paths.push(path);
  }
  return addAndProcess(core, paths, 60_000);
}

/** A core whose model finds the clause unsupported, and the names of the Documents it was handed. */
async function checkingCore(language: Language) {
  const calls: ModelCall[] = [];
  const model = checkingModel({ [IN_DISPUTE[language]]: { verdict: "unsupported" } }, calls);
  const core = startCore(await createTempDataFolder(), {
    createChatModel: scriptedModels(model).createChatModel,
    contradictionWatch: { delayMs: 0 },
  });
  await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
  const handed = () =>
    new Set(
      calls
        .filter(isCheckRun)
        .flatMap((call) => call.results.filter((result) => result.tool === "search_documents"))
        .flatMap((result) => shownPassages(result.text).map((passage) => passage.document)),
    );
  return { core, calls, handed };
}

const evidenceFor = async (core: Core, checked: Document, language: Language) => {
  const found = await core.searchEvidence(IN_DISPUTE[language], {
    checked: { documentIds: [checked.id] },
  });
  return {
    evidence: new Set(found.passages.map((passage) => passage.documentId)),
    leftOut: found.excluded
      .filter((each) => each.documentId !== checked.id)
      .map((each) => [each.documentName, each.reason]),
  };
};

beforeAll(async () => {
  await buildAgentShim();
}, 60_000);

test.each(LANGUAGES)(
  "another report on the same template is evidence until the User checks it, and again once they press Count it (%s)",
  async (language) => {
    const { core } = await checkingCore(language);
    const pair = pairOf(language, TEMPLATE);
    const [second, first] = await add(core, [pair.checked, pair.other]);
    if (!second || !first) throw new Error("Not added.");
    expect((await evidenceFor(core, second, language)).evidence).toEqual(new Set([first.id]));

    await checkFile(core, first.id);
    expect(await evidenceFor(core, second, language)).toEqual({
      evidence: new Set(),
      leftOut: [[first.name, "shared-text"]],
    });

    expect((await core.setCountedAsEvidence(first.id, true)).counted).toBe(true);
    expect(await evidenceFor(core, second, language)).toEqual({
      evidence: new Set([first.id]),
      leftOut: [],
    });
    expect((await core.setCountedAsEvidence(first.id, false)).counted).toBeUndefined();
    expect((await evidenceFor(core, second, language)).leftOut).toEqual([
      [first.name, "shared-text"],
    ]);
  },
  120_000,
);

test.each(LANGUAGES)(
  "a checked first draft with two fifths of the finished text isn't evidence (%s)",
  async (language) => {
    const { core } = await checkingCore(language);
    const finished = agreement(language);
    const [checked, first] = await add(core, [
      { name: "Finished.docx", bytes: wordOf(finished, language) },
      { name: "First.docx", bytes: wordOf(firstClauses(finished, 6), language) },
    ]);
    if (!checked || !first) throw new Error("Not added.");
    await checkFile(core, first.id);
    expect((await evidenceFor(core, checked, language)).leftOut).toEqual([
      ["First", "shared-text"],
    ]);
  },
  120_000,
);

test("a copy can't be counted, and a checked file that shares less than a third is evidence", async () => {
  const { core } = await checkingCore("en");
  const copy = pairOf("en", "a Word file saved again");
  const [checked, again, reply] = await add(core, [
    copy.checked,
    copy.other,
    pairOf("en", REPLY).other,
  ]);
  if (!checked || !again || !reply) throw new Error("Not added.");
  await checkFile(core, again.id);
  await checkFile(core, reply.id);
  await core.setCountedAsEvidence(again.id, true);
  expect(await evidenceFor(core, checked, "en")).toEqual({
    evidence: new Set([reply.id]),
    leftOut: [[again.name, "same-text"]],
  });
}, 120_000);

interface Task {
  task: string;
  sentences: { n: number; text: string }[];
}

test.each(LANGUAGES)(
  "a sentence an AI finds only in the file itself or the draft the User checked before is Not found and names the draft; counted, the same quote supports it (%s)",
  async (language) => {
    const { core } = await startAgentsCore(checkingModel({}), {}, { modelSetUp: false });
    const pair = pairOf(language, DRAFT);
    const [draft, old] = await add(core, [pair.checked, pair.other, pairOf(language, REPLY).other]);
    if (!draft || !old) throw new Error("Not added.");
    await core.setAgentsEnabled(true);
    const { pairing, launch } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [ALL_SHARED_ID],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    const call = async <T>(name: string, args: Record<string, unknown>): Promise<T> => {
      const result = await agent.callTool({ name, arguments: args });
      const said = (result.content as { text?: string }[])[0]?.text ?? "";
      if (result.isError) throw new Error(said);
      return JSON.parse(said) as T;
    };
    await core.checkItem({ item: { kind: "file", documentId: old.id }, pairingId: "none" });
    await core.checkItem({ item: { kind: "file", documentId: draft.id }, pairingId: "none" });
    const client = await connectToFileCheck(core, draft.id);
    const passagesOf = async (documentId: string) =>
      (
        await call<{ passages: { text: string }[] }>("read_passages", { documentId, cited: true })
      ).passages
        .map((each) => each.text)
        .join("\n");
    const passages = await passagesOf(old.id);
    const itsOwn = await passagesOf(draft.id);
    const handle = (sentence: string, within: string) =>
      within.slice(within.indexOf(sentence)).match(/\[:\d+\.\d+[a-z]{2}\]/)?.[0];

    const checkedAs = async (again: boolean, within = passages) => {
      await core.askAgent({
        pairingId: pairing.id,
        mindId: client.targetId,
        ask: { kind: "check", ...(again && { every: true }) },
      });
      const task = await call<Task>("check_mind_yourself", {
        mindId: client.targetId,
        ...(again && { again: true }),
      });
      const sentence = task.sentences.find((each) => passages.includes(each.text));
      if (!sentence) throw new Error("No sentence of the old draft in the task.");
      await call("report_check", {
        mindId: client.targetId,
        task: task.task,
        results: [{ n: sentence.n, verdict: "supported", cites: [handle(sentence.text, within)] }],
      });
      await client.settled();
      return claimSpans(readMind(client), null).find(
        (each) => each.check.text === sentence.text && each.check.state !== "checking",
      )?.check;
    };
    try {
      expect(await checkedAs(false)).toMatchObject({
        state: "unsupported",
        unsupported: { word: "not-found" },
        excluded: [{ documentId: old.id, documentName: old.name, reason: "shared-text" }],
      });
      expect(await checkedAs(true, itsOwn)).toMatchObject({
        state: "unsupported",
        unsupported: { word: "not-found" },
        excluded: [{ documentId: old.id, documentName: old.name, reason: "shared-text" }],
      });
      await core.setCountedAsEvidence(old.id, true);
      expect(await checkedAs(true)).toMatchObject({
        state: "supported",
        evidence: { documentId: old.id },
        excluded: [],
      });
    } finally {
      await agent.close();
    }
  },
  120_000,
);

test.each(LANGUAGES)(
  "a Note's check leaves out the draft the User checked in its own Note (%s)",
  async (language) => {
    const { core, calls, handed } = await checkingCore(language);
    const pair = pairOf(language, DRAFT);
    const [reply] = await add(core, [pairOf(language, REPLY).other]);
    if (!reply) throw new Error("Not added.");
    const draft = await importWordBytes(
      core,
      await createSourceFolder(),
      Buffer.from(pair.other.bytes),
      { name: pair.other.name, origin: "own", folderId: null, addOriginal: true },
    );
    const documents = await waitForDocuments(core, (all) => {
      expect(all.filter((each) => each.status === "ready")).toHaveLength(2);
    });
    const old = documents.find((each) => each.id !== reply.id);
    const { mindId } = await importWordBytes(
      core,
      await createSourceFolder(),
      Buffer.from(pair.checked.bytes),
      { name: pair.checked.name, origin: "own", folderId: null, addOriginal: false },
    );
    await core.checkMind({ requestId: "before", mindId, mode: "all" });
    expect(handed()).toContain(old?.name);

    await core.checkMind({ requestId: "old", mindId: draft.mindId, mode: "all" });
    calls.length = 0;
    await core.checkMind({ requestId: "after", mindId, mode: "all" });
    expect(handed()).toEqual(new Set([reply.name]));
  },
  120_000,
);

test("the watch leaves out the checked draft of the Note's file, and still reads a checked file that only shares its text with what the sentence cites", async () => {
  const { core, calls, handed } = await checkingCore("en");
  const draft = pairOf("en", DRAFT);
  const template = pairOf("en", TEMPLATE);
  const [old, reply] = await add(core, [draft.other, pairOf("en", REPLY).other]);
  if (!old || !reply) throw new Error("Not added.");
  await checkFile(core, old.id);
  const folder = await core.createLibraryGroup({ name: "Agreements", description: "" });
  await core.moveToFolder({ documentIds: [old.id, reply.id], folderId: folder.id });
  const cited = (document: Document) => [
    {
      type: "paragraph",
      attrs: { id: "cited" },
      content: [
        { type: "text", text: `${IN_DISPUTE.en} ` },
        {
          type: "citation",
          attrs: {
            passageId: "passage-1",
            documentId: document.id,
            documentName: document.name,
            contentHash: document.contentHash,
            pageFrom: null,
            pageTo: null,
            location: null,
            quote: IN_DISPUTE.en,
            check: "found",
            checkReason: null,
          },
        },
      ],
    },
  ];
  const { mindId, client } = await importWordBytes(
    core,
    await createSourceFolder(),
    Buffer.from(draft.checked.bytes),
    { name: draft.checked.name, origin: "own", folderId: folder.id, addOriginal: false },
  );
  const [source] = await add(core, [template.other]);
  if (!source) throw new Error("Not added.");
  writeMind(client, cited(source));
  await client.settled();
  calls.length = 0;
  await core.checkContradictions({ requestId: "imported", mindId });
  expect(handed()).toEqual(new Set([reply.name]));

  const own = await core.createMind({ title: "Letter", folderId: folder.id });
  const letter = await connectToMind(core, own.id);
  writeMind(letter, cited(source));
  await letter.settled();
  calls.length = 0;
  await core.checkContradictions({ requestId: "own", mindId: own.id });
  expect(handed()).toEqual(new Set([old.name, reply.name]));
}, 120_000);

test("with only a checked report on the same template beside it, a check says that file isn't counted, and checks once it is", async () => {
  const { core } = await checkingCore("en");
  const pair = pairOf("en", TEMPLATE);
  const [second, first] = await add(core, [pair.checked, pair.other]);
  if (!second || !first) throw new Error("Not added.");
  await checkFile(core, first.id);
  const check = async () => appResult((await checkFile(core, second.id)).start);
  expect(await check()).toEqual({
    kind: "no-documents",
    folderId: null,
    sharedText: { documentId: first.id, documentName: first.name },
  });
  await core.setCountedAsEvidence(first.id, true);
  expect((await check())?.kind).toBe("checked");
}, 120_000);
