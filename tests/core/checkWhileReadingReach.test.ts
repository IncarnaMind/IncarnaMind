import { randomUUID } from "node:crypto";
import { beforeAll, expect, onTestFinished, test } from "vitest";
import type { Core, Document } from "../../src/core";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import {
  createMemoryKeychain,
  createTempDataFolder,
  NO_MODEL_FILES,
  startCore,
} from "../helpers/core";
import {
  addAndProcess,
  createSourceFolder,
  waitForDocuments,
  writeSourceFile,
} from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { readMind, writeMind } from "../helpers/minds";
import { scriptedModels } from "../helpers/models";
import { buildPdf } from "../helpers/pdf";
import { heldRecognizerFor, picture, structured } from "../helpers/scanChecks";

/*
 * What the hold Not checked yet may lean on while a PDF's scanned pages are read (#3289): only a
 * PDF the Note's checks may read, named as the Note's own Citation names it; and a Check an
 * outside program was handed before the app last started, whose time is gone, is held for a PDF
 * whose pages landed since.
 */

const SENTENCE = "Penguins nest on the cliffs.";
const TIDES = "# Tides\n\nNeap tides come between the spring tides.\n";
const harbourPdf = () =>
  buildPdf([
    { lines: ["Slide 1: the harbour plan names wombat berths."] },
    { scan: picture("en-clean") },
  ]);
const heldScan = () =>
  heldRecognizerFor({
    pages: { 2: { lines: ["The scanned page says quokkas live on the island."] } },
  });

const reading = (core: Core, id: string, still: boolean) =>
  waitForDocuments(
    core,
    (documents) => {
      const found = documents.find((each) => each.id === id);
      expect(found?.stillReading !== undefined).toBe(still);
    },
    30_000,
  );

/** A Note outside any Folder whose one sentence cites the Harbour plan PDF, its scan held. */
async function noteCiting(cited: (core: Core, harbour: Document) => Promise<void>) {
  const scan = heldScan();
  const core = startCore(await createTempDataFolder(), {
    textRecognizer: scan.recognizer,
    textRecognitionModelSource: NO_MODEL_FILES,
    createChatModel: scriptedModels(checkingModel({ [SENTENCE]: { verdict: "unsupported" } }))
      .createChatModel,
  });
  onTestFinished(() => core.close());
  await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
  const sources = await createSourceFolder();
  // A Document read whole, so the Note's check has something to search beside the PDF.
  await addAndProcess(core, [await writeSourceFile(sources, "Tides.md", TIDES)]);
  const {
    documents: [harbour],
  } = await core.addDocuments([await writeSourceFile(sources, "Harbour plan.pdf", harbourPdf())]);
  if (!harbour) throw new Error("Not added.");
  await reading(core, harbour.id, true);
  const [now] = await core
    .listDocuments()
    .then((all) => all.filter((each) => each.id === harbour.id));
  if (!now) throw new Error("Not listed.");
  const mind = await core.createMind({ title: "Harbour", folderId: null });
  const client = await connectToMind(core, mind.id);
  writeMind(client, [
    {
      type: "paragraph",
      attrs: { id: randomUUID() },
      content: [
        { type: "text", text: SENTENCE },
        {
          type: "citation",
          attrs: {
            passageId: "passage-1",
            documentId: now.id,
            documentName: "Harbour plan",
            contentHash: now.contentHash,
            pageFrom: 1,
            pageTo: 1,
            quote: "the harbour plan names wombat berths",
            check: "found",
            checkReason: null,
          },
        },
      ],
    },
  ]);
  await client.settled();
  await cited(core, now);
  expect(
    await core.checkMind({ requestId: randomUUID(), mindId: mind.id, mode: "changed" }),
  ).toMatchObject({ kind: "checked" });
  await client.settled();
  const [span] = claimSpans(readMind(client), null);
  return span?.check;
}

// protects=a sentence citing a PDF that now sits behind another Folder's wall is never held for it, and its mark names nothing of it; fails_when=the hold looks the cited PDF up whatever its wall and writes its name, or a count, into the Note; no_claim=a PDF the Note may read, tested below.
test("a cited PDF behind another Folder's wall holds nothing and is never named", async () => {
  const check = await noteCiting(async (core, harbour) => {
    const sealed = await core.createLibraryGroup({
      name: "Sealed",
      description: "",
      keepInside: true,
    });
    await core.assignDocumentGroup(harbour.id, sealed.id);
    await core.renameDocument(harbour.id, "Harbour plan, sealed");
  });
  expect(check?.reason ?? "").not.toMatch(/^pages-reading/);
  expect(JSON.stringify(check)).not.toContain("sealed");
});

// protects=a held sentence names the PDF as its own Citation names it, not by a newer name; fails_when=the hold writes the PDF's current name; no_claim=a sentence with no Citation, which names its scope's PDF by its name.
test("a held sentence names its PDF as its Citation does", async () => {
  const check = await noteCiting(async (core, harbour) => {
    await core.renameDocument(harbour.id, "Harbour plan, renamed");
  });
  expect(check).toMatchObject({
    state: "not-checked",
    reason: "pages-reading",
    detail: "Harbour plan",
  });
});

beforeAll(async () => {
  await buildAgentShim();
}, 60_000);

// protects=a Check an outside program was handed before the app last started, reported after a PDF's scanned pages landed, is held, since what it searched can't be told; fails_when=the time of reporting stands in for the lost time it was handed out, and Not found is kept; no_claim=a task handed out in this session, whose time is kept (checkWhileReading).
test("a Check handed out before a restart and reported after the pages landed is held", async () => {
  const first = heldScan();
  // One keychain for both starts, as the computer's own keeps the agent's key over a restart.
  const keychain = createMemoryKeychain();
  const { core, dataDir } = await startAgentsCore(checkingModel({}), {
    keychain,
    textRecognizer: first.recognizer,
    textRecognitionModelSource: NO_MODEL_FILES,
  });
  const sources = await createSourceFolder();
  const {
    documents: [harbour],
  } = await core.addDocuments([await writeSourceFile(sources, "Harbour plan.pdf", harbourPdf())]);
  if (!harbour) throw new Error("Not added.");
  await reading(core, harbour.id, true);
  const coast = await core.createLibraryGroup({ name: "Coast", description: "" });
  await core.assignDocumentGroup(harbour.id, coast.id);
  await core.setAgentsEnabled(true);
  const { launch } = await core.connectAgent({
    name: "Claude Code",
    folderIds: [coast.id],
    propose: true,
  });
  const before = await connectLegacyAgent(launch);
  const { mindId } = structured<{ mindId: string }>(
    await before.callTool({
      name: "create_mind",
      arguments: { title: "Harbour", markdown: SENTENCE },
    }),
  );
  const given = structured<{ task: string }>(
    await before.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
  );
  await before.close();
  await core.close();

  const second = heldScan();
  const { core: again } = await startAgentsCore(
    checkingModel({}),
    { keychain, textRecognizer: second.recognizer, textRecognitionModelSource: NO_MODEL_FILES },
    { dataDir, modelSetUp: false },
  );
  onTestFinished(() => again.close());
  // The same agent, connected again after the restart.
  const agent = await connectLegacyAgent(launch);
  onTestFinished(() => agent.close());
  second.open();
  await reading(again, harbour.id, false);
  structured(
    await agent.callTool({
      name: "report_check",
      arguments: { mindId, task: given.task, results: [{ n: 1, verdict: "not found", cites: [] }] },
    }),
  );
  const client = await connectToMind(again, mindId);
  await client.settled();
  const [span] = claimSpans(readMind(client), null);
  expect(span?.check).toMatchObject({
    state: "not-checked",
    reason: "pages-reading",
    detail: "Harbour plan",
  });
});
