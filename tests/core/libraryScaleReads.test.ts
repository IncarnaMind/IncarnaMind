import { resolve } from "node:path";
import { StatementSync } from "node:sqlite";
import { expect, test, vi } from "vitest";
import type { Core } from "../../src/core";
import { ALL_SHARED_ID } from "../../src/core/api";
import { connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { createTempDataFolder, startCore } from "../helpers/core";
import {
  addAndProcess,
  createSourceFolder,
  waitForProcessing,
  writeSourceFile,
} from "../helpers/documents";
import { replyingModel } from "../helpers/models";

/**
 * The window asks for a Note's figure schedule and the Documents added since a Note's checks again
 * on every change to the Note or to the Library, and an agent lists the Notes it reads on almost
 * every request. Each answer reads every Document from its row alone: reading a whole Document's
 * record costs queries for each one, and during a 2,000-Document import those calls took most of
 * the main process's busy time (#2772).
 */

const EXAMPLES = resolve(__dirname, "../../resources/examples");

async function libraryOf(count: number): Promise<Core> {
  const core = startCore(await createTempDataFolder());
  const folder = await createSourceFolder();
  const paths: string[] = [];
  for (let i = 1; i <= count; i++) {
    paths.push(
      await writeSourceFile(folder, `Tide notes ${i}.md`, `# Tide notes ${i}\n\nHigh water ${i}.`),
    );
  }
  await addAndProcess(core, paths);
  return core;
}

/** The database reads `ask` makes as it is called: the core answers each of these synchronously. */
function readsOf<T>(ask: () => Promise<T>): { reads: number; asked: Promise<T> } {
  const get = vi.spyOn(StatementSync.prototype, "get");
  const all = vi.spyOn(StatementSync.prototype, "all");
  try {
    const asked = ask();
    return { reads: get.mock.calls.length + all.mock.calls.length, asked };
  } finally {
    get.mockRestore();
    all.mockRestore();
  }
}

/** The database reads `ask` makes until it has answered, its waits included. */
async function readsUntilAnswered(ask: () => Promise<unknown>): Promise<number> {
  const get = vi.spyOn(StatementSync.prototype, "get");
  const all = vi.spyOn(StatementSync.prototype, "all");
  try {
    await ask();
    return get.mock.calls.length + all.mock.calls.length;
  } finally {
    get.mockRestore();
    all.mockRestore();
  }
}

async function readsAt(
  count: number,
  ask: (core: Core, mindId: string) => Promise<unknown>,
): Promise<number> {
  const core = await libraryOf(count);
  const mind = await core.createMind({ title: "Tides" });
  const { reads, asked } = readsOf(() => ask(core, mind.id));
  await asked;
  return reads;
}

test("a Note's figure schedule reads as much with 12 Documents as with 2", async () => {
  const ask = (core: Core, mindId: string) => core.getFigureScheduleChange(mindId, null);
  const two = await readsAt(2, ask);
  expect(two).toBeGreaterThan(0);
  expect(await readsAt(12, ask)).toBe(two);
});

test("the Documents added since a Note's checks read as much with 12 Documents as with 2", async () => {
  const ask = (core: Core, mindId: string) => core.documentsAddedSinceChecks(mindId);
  const two = await readsAt(2, ask);
  expect(two).toBeGreaterThan(0);
  expect(await readsAt(12, ask)).toBe(two);
});

// protects=an agent asked in an example lists the Notes it reads as fast in a big Library as in a small one: what it was lent, and which Notes are the examples, are read once a call, not once a Note (#3791); fails_when=each Note the list weighs reads the examples and their requests again
test("an agent lent an example lists 12 Notes with about as many reads as 2", async () => {
  const counts: number[] = [];
  for (const count of [2, 12]) {
    const { core } = await startAgentsCore(replyingModel(), { paths: { examples: EXAMPLES } });
    await core.setAgentsEnabled(true);
    const made = await core.createExamples();
    // In no Folder, each Note is weighed on its own: given all, the agent reads it unless it is an example.
    for (let i = 1; i <= count; i++) await core.createMind({ title: `Tides ${i}` });
    // A call reads the record of each Note no older than the pairing, to see whether the pairing
    // wrote it; Notes made in the very millisecond the pairing is would each be read once more.
    const newest =
      (await core.listMinds())
        .map((mind) => mind.createdAt)
        .sort()
        .at(-1) ?? "";
    await vi.waitFor(() => expect(new Date().toISOString() > newest).toBe(true));
    const { launch, pairing } = await core.connectAgent({
      name: "Claude Code",
      folderIds: [ALL_SHARED_ID],
      propose: false,
    });
    const agent = await connectLegacyAgent(launch);
    await core.askAgent({
      pairingId: pairing.id,
      mindId: made.mindId,
      ask: { kind: "question", text: "What was gross margin in the third quarter?" },
      onScreen: [],
      scope: null,
    });
    const list = () => agent.callTool({ name: "list_minds", arguments: {} });
    await list();
    // The core reads a Note again for ⌘K's search half a second after it is stored, and a search
    // does so at once: left to its timer, that reading could land in the count.
    await core.searchMinds("tides");
    // The examples' Documents are read in the background: left to run, that work lands in one
    // count and not the other (#1741).
    const examples = (await core.listDocuments()).map(({ id }) => id);
    await waitForProcessing(core, examples);
    counts.push(await readsUntilAnswered(list));
  }
  // Read for each Note, the examples and their requests took about 120 reads a Note: 339 for 2
  // Notes, 1,541 for 12. Read once a call, the list takes about as many for 12 as for 2.
  const [two = 0, twelve = 0] = counts;
  expect(two).toBeGreaterThan(0);
  expect(twelve - two).toBeLessThan(10);
});

test("check_mind_yourself and report_check avoid scanning passage lengths and re-querying all document names per passage", async () => {
  const { core } = await startAgentsCore(replyingModel());
  await core.setAgentsEnabled(true);
  const folder = await createSourceFolder();
  const vtt = [
    "WEBVTT",
    "",
    "00:00:01.000 --> 00:00:05.000",
    "<v Speaker 1>North quay handled 142 ferries in May.",
    "",
    "00:00:06.000 --> 00:00:10.000",
    "<v Speaker 2>South quay handled 88 ferries in May.",
    "",
    "00:00:11.000 --> 00:00:15.000",
    "<v Speaker 1>East quay handled 64 ferries in May.",
    "",
  ].join("\n");
  const paths = [await writeSourceFile(folder, "Harbour call.vtt", vtt)];
  for (let i = 1; i <= 6; i++) {
    paths.push(
      await writeSourceFile(
        folder,
        `Quay log ${i}.md`,
        `# Quay log ${i}\n\nQuay ${i} handled ${10 + i} ferries in May.`,
      ),
    );
  }
  const addedDocs = await addAndProcess(core, paths);
  const transcript = addedDocs.find((doc) => doc.kind === "transcript");
  expect(transcript).toBeDefined();
  if (!transcript) return;
  const group = await core.createLibraryGroup({ name: "Harbour", description: "" });
  await core.moveToFolder({
    folderId: group.id,
    documentIds: addedDocs.map((doc) => doc.id),
  });

  const { launch } = await core.connectAgent({
    name: "Claude Code",
    folderIds: [group.id],
    propose: true,
  });
  const agent = await connectLegacyAgent(launch);
  const created = await agent.callTool({
    name: "create_mind",
    arguments: {
      title: "Harbour check",
      folderId: group.id,
      markdown: [
        "North quay handled 142 ferries in May.",
        "South quay handled 88 ferries in May.",
        "East quay handled 64 ferries in May.",
      ].join("\n\n"),
    },
  });
  expect(created.isError, JSON.stringify(created.content)).not.toBe(true);
  const mindId = (created.structuredContent as { mindId: string }).mindId;

  const ranSql: string[] = [];
  const origAll = StatementSync.prototype.all;
  const origGet = StatementSync.prototype.get;
  const allSpy = vi.spyOn(StatementSync.prototype, "all").mockImplementation(function (
    this: StatementSync,
    ...args: Parameters<typeof origAll>
  ) {
    ranSql.push(this.sourceSQL);
    return origAll.apply(this, args);
  });
  const getSpy = vi.spyOn(StatementSync.prototype, "get").mockImplementation(function (
    this: StatementSync,
    ...args: Parameters<typeof origGet>
  ) {
    ranSql.push(this.sourceSQL);
    return origGet.apply(this, args);
  });
  try {
    const taskRes = await agent.callTool({
      name: "check_mind_yourself",
      arguments: { mindId },
    });
    expect(taskRes.isError, JSON.stringify(taskRes.content)).not.toBe(true);
    for (const query of [
      "North quay 142 ferries",
      "South quay 88 ferries",
      "East quay 64 ferries",
    ]) {
      const searchRes = await agent.callTool({
        name: "search",
        arguments: { query, cited: true, folderIds: [group.id] },
      });
      expect(searchRes.isError, JSON.stringify(searchRes.content)).not.toBe(true);
    }
    const taskData = taskRes.structuredContent as {
      task?: string;
      sentences?: { n: number }[];
    };
    expect(taskData.task).toBeTruthy();
    const reportRes = await agent.callTool({
      name: "report_check",
      arguments: {
        mindId,
        task: taskData.task,
        results: (taskData.sentences ?? []).map((s) => ({
          n: s.n,
          verdict: "not found",
          note: "Test verdict.",
        })),
      },
    });
    expect(reportRes.isError, JSON.stringify(reportRes.content)).not.toBe(true);
  } finally {
    allSpy.mockRestore();
    getSpy.mockRestore();
  }

  const lengthScans = ranSql.filter((sql) => sql.includes("sum(length(p.text))"));
  expect(lengthScans).toEqual([]);
  const nameListReads = ranSql.filter((sql) =>
    sql.includes("SELECT id, content_hash, name, title, speakers, not_cited FROM documents"),
  );
  expect(nameListReads.length).toBeLessThanOrEqual(1);

  // Verify the document names cache invalidates independently on rename and on speaker updates.
  await core.renameDocument(transcript.id, "Renamed harbour call.vtt");
  const afterRename = await agent.callTool({
    name: "search",
    arguments: { query: "North quay 142 ferries", cited: true, folderIds: [group.id] },
  });
  expect(afterRename.isError).not.toBe(true);
  expect(JSON.stringify(afterRename.structuredContent ?? afterRename.content)).toContain(
    "Renamed harbour call",
  );

  await core.setTranscriptSpeakers({
    documentId: transcript.id,
    speakers: { labels: { "Speaker 1": "Captain Lee" }, lines: {} },
  });
  const afterSpeakers = await agent.callTool({
    name: "search",
    arguments: { query: "North quay 142 ferries", cited: true, folderIds: [group.id] },
  });
  expect(afterSpeakers.isError).not.toBe(true);
  expect(JSON.stringify(afterSpeakers.structuredContent ?? afterSpeakers.content)).toContain(
    "Captain Lee",
  );
});
