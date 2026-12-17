import { join } from "node:path";
import { beforeAll, expect, test } from "vitest";
import { DATABASE_FILE } from "../../src/core";
import type { OwnAiRunner, OwnAiStatus } from "../../src/core/adapters";
import { openDatabase } from "../../src/core/storage";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { buildAgentShim, connectLegacyAgent, resultText, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import {
  addAndProcess,
  createSourceFolder,
  waitForProcessing,
  writeSourceFile,
} from "../helpers/documents";
import { WorkbookBuilder } from "../helpers/financeWorkbooks";
import { connectToMind } from "../helpers/mindClient";
import { note, readMind, writeMind } from "../helpers/minds";
import { buildPdf } from "../helpers/pdf";

interface Task {
  sentences: { text: string; passages?: string[] }[];
  passages: { ref: string; documentId: string; text: string }[];
}
const structured = <T>(result: unknown): T => {
  const value = result as {
    isError?: boolean;
    structuredContent?: T;
    content?: { text?: string }[];
  };
  expect(value.isError ?? false, value.content?.[0]?.text).toBe(false);
  if (!value.structuredContent) throw new Error("Missing tool result");
  return value.structuredContent;
};

beforeAll(async () => {
  await buildAgentShim();
}, 60_000);

test("search and Check keep copies with different hidden-sheet settings", async () => {
  let activeMind = "";
  let task: Task | undefined;
  const ownAi: OwnAiRunner = {
    installed: async () => true,
    purge: async () => true,
    choosesModes: () => true,
    status: async (): Promise<OwnAiStatus> => ({ kind: "ready" }),
    run: async (request) => {
      request.started?.();
      const agent = await connectLegacyAgent(request.server);
      try {
        task = structured<Task>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId: activeMind } }),
        );
        return { kind: "finished", reply: "Done." };
      } finally {
        await agent.close();
      }
    },
  };
  const { core, dataDir } = await startAgentsCore(
    checkingModel({}, []),
    { ownAi },
    { modelSetUp: false },
  );
  const folder = await core.createLibraryGroup({ name: "In scope", description: "" });
  const outside = await core.createLibraryGroup({ name: "Outside scope", description: "" });
  const dir = await createSourceFolder();
  const book = new WorkbookBuilder();
  book.sheet("Visible").text("A1", "Commonwater evidence reports 17 tonnes.");
  const hidden = book.sheet("Hidden");
  hidden.state = "hidden";
  hidden.text("A1", "Veilquartz reserves reached 77 tonnes.");
  const bytes = book.xlsx();
  const first = (await addAndProcess(core, [await writeSourceFile(dir, "Earlier.xlsx", bytes)]))[0];
  const second = (await addAndProcess(core, [await writeSourceFile(dir, "Later.xlsx", bytes)]))[0];
  if (!first || !second) throw new Error("Missing workbook copies");
  expect(first.contentHash).toBe(second.contentHash);
  await core.assignDocumentGroup(first.id, folder.id);
  await core.assignDocumentGroup(second.id, folder.id);
  await core.setAgentsEnabled(true);
  const { launch } = await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [folder.id, outside.id],
    propose: false,
  });
  const searcher = await connectLegacyAgent(launch);

  const ids = async (query: string, documentIds?: string[]) =>
    new Set(
      (
        await core.searchPassages(query, {
          mode: "keyword",
          limit: 100,
          ...(documentIds && { documentIds }),
        })
      ).map((hit) => hit.documentId),
    );
  const searchIds = async (query: string) => {
    const result = await searcher.callTool({ name: "search", arguments: { query } });
    const parsed = JSON.parse(resultText(result)) as { passages: { documentId: string }[] };
    return new Set(parsed.passages.map((passage) => passage.documentId));
  };
  const check = async (inFolder: string, sentence: string): Promise<Set<string>> => {
    const mind = await core.createMind({ title: "Check", folderId: inFolder });
    activeMind = mind.id;
    const client = await connectToMind(core, mind.id);
    writeMind(client, [note(sentence)]);
    await client.settled();
    task = undefined;
    const ended = new Promise<void>((resolve) => {
      const off = core.on("agents.ownCheck", (event) => {
        if (event.mindId === mind.id) {
          off();
          resolve();
        }
      });
    });
    expect(await core.checkWithOwnAi(mind.id)).toMatchObject({ kind: "started" });
    await ended;
    const seen = task as Task | undefined;
    if (!seen) throw new Error("No Check task");
    const refs = new Set(seen.sentences.find((line) => line.text === sentence)?.passages ?? []);
    const sought = sentence.split(" ")[0]?.toLowerCase() ?? "";
    return new Set(
      seen.passages
        .filter((passage) => refs.has(passage.ref) && passage.text.toLowerCase().includes(sought))
        .map((passage) => passage.documentId),
    );
  };
  const setHidden = async (id: string, value: boolean) => {
    await core.readHiddenSheets(id, value);
    await waitForProcessing(core, [id]);
  };
  const assertCase = async (expectedCommon: string[], expectedHidden: string[]) => {
    expect(await ids("commonwater")).toEqual(new Set(expectedCommon));
    expect(await ids("veilquartz")).toEqual(new Set(expectedHidden));
    expect(await searchIds("commonwater")).toEqual(new Set(expectedCommon));
    expect(await searchIds("veilquartz")).toEqual(new Set(expectedHidden));
    expect(await check(folder.id, "Commonwater evidence reports 17 tonnes.")).toEqual(
      new Set(expectedCommon),
    );
    expect(await check(folder.id, "Veilquartz reserves reached 77 tonnes.")).toEqual(
      new Set(expectedHidden),
    );
  };

  await assertCase([first.id], []);
  await setHidden(second.id, true);
  await assertCase([first.id, second.id], [second.id]);
  await setHidden(second.id, false);
  await setHidden(first.id, true);
  await assertCase([first.id, second.id], [first.id]);
  await setHidden(second.id, true);
  await assertCase([first.id], [first.id]);

  await core.assignDocumentGroup(second.id, outside.id);
  expect(await ids("veilquartz", [first.id])).toEqual(new Set([first.id]));
  expect(await check(folder.id, "Veilquartz reserves reached 77 tonnes.")).toEqual(
    new Set([first.id]),
  );
  await setHidden(first.id, false);
  expect(await ids("veilquartz", [first.id])).toEqual(new Set());
  expect(await check(folder.id, "Veilquartz reserves reached 77 tonnes.")).toEqual(new Set());

  const pdf = buildPdf([{ lines: ["Orchardcobalt export records 44 tonnes."] }]);
  const pdfFirst = (await addAndProcess(core, [await writeSourceFile(dir, "Earlier.pdf", pdf)]))[0];
  const pdfSecond = (await addAndProcess(core, [await writeSourceFile(dir, "Later.pdf", pdf)]))[0];
  if (!pdfFirst || !pdfSecond) throw new Error("Missing PDF copies");
  await core.assignDocumentGroup(pdfFirst.id, folder.id);
  await core.assignDocumentGroup(pdfSecond.id, folder.id);
  expect(await ids("orchardcobalt")).toEqual(new Set([pdfFirst.id]));
  expect(await check(folder.id, "Orchardcobalt export records 44 tonnes.")).toEqual(
    new Set([pdfFirst.id]),
  );

  const text = "Encodingbeacon records 91 tonnes.";
  const textFirst = (
    await addAndProcess(core, [await writeSourceFile(dir, "Earlier.md", text)])
  )[0];
  const textSecond = (await addAndProcess(core, [await writeSourceFile(dir, "Later.md", text)]))[0];
  if (!textFirst || !textSecond) throw new Error("Missing text copies");
  await core.assignDocumentGroup(textFirst.id, folder.id);
  await core.assignDocumentGroup(textSecond.id, folder.id);
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  try {
    db.run("UPDATE documents SET text_encoding = ? WHERE id = ?", ["windows-1252", textSecond.id]);
  } finally {
    db.close();
  }
  expect(await ids("encodingbeacon")).toEqual(new Set([textFirst.id, textSecond.id]));
  expect(await searchIds("encodingbeacon")).toEqual(new Set([textFirst.id, textSecond.id]));
  expect(await check(folder.id, text)).toEqual(new Set([textFirst.id, textSecond.id]));
}, 180_000);

test("a Check supports a sentence from the later copy's hidden sheet", async () => {
  const sentence = "Veilquartz reserves reached 77 tonnes.";
  const { core } = await startAgentsCore(
    checkingModel({ [sentence]: { verdict: "supported", quote: sentence } }, []),
    {},
    { modelSetUp: true },
  );
  const folder = await core.createLibraryGroup({ name: "Sources", description: "" });
  const dir = await createSourceFolder();
  const book = new WorkbookBuilder();
  book.sheet("Visible").text("A1", "Commonwater evidence reports 17 tonnes.");
  const hidden = book.sheet("Hidden");
  hidden.state = "hidden";
  hidden.text("A1", sentence);
  const bytes = book.xlsx();
  const first = (await addAndProcess(core, [await writeSourceFile(dir, "Earlier.xlsx", bytes)]))[0];
  const second = (await addAndProcess(core, [await writeSourceFile(dir, "Later.xlsx", bytes)]))[0];
  if (!first || !second) throw new Error("Missing workbook copies");
  await core.assignDocumentGroup(first.id, folder.id);
  await core.assignDocumentGroup(second.id, folder.id);
  await core.readHiddenSheets(second.id, true);
  await waitForProcessing(core, [second.id]);
  const mind = await core.createMind({ title: "Check", folderId: folder.id });
  const client = await connectToMind(core, mind.id);
  writeMind(client, [note(sentence)]);
  await client.settled();
  await core.checkMind({ mindId: mind.id, requestId: "hidden-copy", mode: "all" });
  await client.settled();
  const spans = claimSpans(readMind(client), null);
  expect(spans[0]?.check.state).toBe("supported");
  expect(spans[0]?.check.evidence?.documentId).toBe(second.id);
}, 120_000);
