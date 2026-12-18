/**
 * Outside agents (#351): an agent connects through the shim the app ships,
 * as Claude Code or Codex would, with the MCP SDK's own client, and searches,
 * reads and cites only the Folders its pairing may read.
 */
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { type Core, DATABASE_FILE } from "../../src/core";
import { agentSocketPath, isSocketPathUsable, MAX_SOCKET_PATH_BYTES } from "../../src/core/agents";
import { READ_PART_TOKENS } from "../../src/core/agents/access";
import { SORTING_MOST, type SortingBatch } from "../../src/core/agents/sorting";
import { estimateTokens } from "../../src/core/answers/context";
import { ALL_SHARED_ID } from "../../src/core/api";
import { openDatabase } from "../../src/core/storage";
import { translate } from "../../src/shared/i18n";
import {
  agentsAdapter,
  buildAgentShim,
  connectLegacyAgent,
  connectModernAgent,
  resultText,
  startAgentsCore,
} from "../helpers/agents";
import { citingModel } from "../helpers/citations";
import { createTempDataFolder, startCore, type TestAdapters } from "../helpers/core";
import {
  addAndProcess,
  createSourceFolder,
  waitForProcessing,
  writeSourceFile,
} from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { writeMind } from "../helpers/minds";
import { replyingModel } from "../helpers/models";
import { paragraph, run, wordFile } from "../helpers/word";
import { importWordBytes } from "../helpers/wordMinds";

const TIDES = [
  "# Tides",
  "",
  "## Spring tides",
  "",
  "Spring tides happen twice a month, at new moon and full moon, when the sun and the moon pull in line. Their range is the largest of the month.",
  "",
  "## Neap tides",
  "",
  "Neap tides come at the first and third quarters of the moon, when the sun and the moon pull at right angles. Their range is the smallest of the month.",
].join("\n");

const BUDGET = [
  "# Budget 2026",
  "",
  "The harbour budget for 2026 sets aside 4.2 million for dredging the channel before the spring tides.",
].join("\n");

const SPRING = "Spring tides happen twice a month, at new moon and full moon";

/** A Tool call's typed result, once it is known not to be a refusal. */
const structured = <T>(result: unknown): T => {
  const { isError, structuredContent } = result as {
    isError?: boolean;
    structuredContent?: unknown;
  };
  expect(isError ?? false).toBe(false);
  return structuredContent as T;
};

interface SearchOut {
  passages: {
    passageId: string;
    documentId: string;
    document: string;
    location: string | null;
    text: string;
  }[];
  page: number;
  more: boolean;
}

/** Two Folders: "Coast" with Tides.md, "Finance" with Budget.md. */
async function withLibrary(core: Core) {
  const sources = await createSourceFolder();
  const [tides, budget] = await addAndProcess(core, [
    await writeSourceFile(sources, "Tides.md", TIDES),
    await writeSourceFile(sources, "Budget.md", BUDGET),
  ]);
  if (!tides || !budget) throw new Error("The Documents weren't added.");
  const coast = await core.createLibraryGroup({ name: "Coast", description: "The sea." });
  const finance = await core.createLibraryGroup({ name: "Finance", description: "Money." });
  await core.assignDocumentGroup(tides.id, coast.id);
  await core.assignDocumentGroup(budget.id, finance.id);
  return { tides, budget, coast, finance };
}

/** A core with agents on, the two Folders, and a pairing that may read "Coast". */
async function pairedToCoast(model = replyingModel(), adapters: TestAdapters = {}) {
  const started = await startAgentsCore(model, adapters);
  const library = await withLibrary(started.core);
  await started.core.setAgentsEnabled(true);
  const connected = await started.core.connectAgent({
    name: "Claude Code",
    folderIds: [library.coast.id],
  });
  return { ...started, ...library, ...connected };
}

/** The kept sorting engine's tests: Organize on, as it is frozen in the app (#4649). */
const ORGANIZE_ON: TestAdapters = { backgroundTagging: true };

describe("outside agents", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  it("are off by default: nothing listens, and the shim says IncarnaMind isn't reachable", async () => {
    const { core } = await startAgentsCore(replyingModel());
    expect(await core.getAgents()).toEqual({
      enabled: false,
      paused: null,
      pairings: [],
      skills: [],
      skillsOutOfDate: [],
      awaitingInstall: [],
      shimsOutOfDate: [],
      hostedEnabled: [],
      checksOnly: [],
      tickedOnly: [],
      customAcpCommand: null,
    });
    const { launch, pairing } = await core.connectAgent({ name: "Codex", client: "codex" });
    expect(pairing).toMatchObject({ name: "Codex", client: "codex", folderIds: [] });
    await expect(core.connectAgent({ name: "Codex" })).rejects.toThrow(/already connected/);
    await expect(core.connectAgent({ name: "Odd", client: "../codex" })).rejects.toThrow();

    await expect(connectLegacyAgent(launch)).rejects.toThrow(/IncarnaMind isn't open/);
  });

  it("search the paired Folder: Passages with their Locations and text, and cite the words a claim rests on", async () => {
    const { core, launch, tides, pairing } = await pairedToCoast();
    const agent = await connectLegacyAgent(launch);

    const found = structured<SearchOut>(
      await agent.callTool({ name: "search", arguments: { query: "spring tides new moon" } }),
    );
    expect(found.passages.length).toBeGreaterThan(0);
    const [first] = found.passages;
    expect(first).toMatchObject({ documentId: tides.id, document: "Tides" });
    expect(first?.location).toContain("Spring tides");
    expect(first?.text).toContain(SPRING);
    // No ready Citation: one of its best sentence went after claims on other words.
    expect(first).not.toHaveProperty("cite");
    expect(first).not.toHaveProperty("quote");
    // The text an agent reads comes as JSON too, for clients that read only text.
    const asText: unknown = JSON.parse(
      resultText(await agent.callTool({ name: "search", arguments: { query: "spring tides" } })),
    );
    expect(asText).toHaveProperty("passages");
    const { citations } = structured<{ citations: { cite: string | null }[] }>(
      await agent.callTool({
        name: "cite",
        arguments: { citations: [{ passageId: first?.passageId, quote: SPRING }] },
      }),
    );
    const cite = citations[0]?.cite;
    expect(cite).toMatch(/^\[cite:[a-z0-9]{8}\]$/);

    const checked = structured<{ citations: { check: string }[]; uncited: string[] }>(
      await agent.callTool({
        name: "check_citations",
        arguments: {
          text: [
            "## When tides are high",
            `Spring tides come at new and full moon ${cite}. The moon is made of cheese and nobody cites it.`,
            // Cited after its full stop, as agents often write it: the Citation is this sentence's.
            `- Spring tides come twice in every month. ${cite}`,
            "| Tide type | When it comes in the month |",
            "| --- | --- |",
          ].join("\n"),
        },
      }),
    );
    expect(checked.citations).toEqual([expect.objectContaining({ check: "found" })]);
    expect(checked.uncited).toEqual(["The moon is made of cheese and nobody cites it."]);

    const activity = await core.listAgentActivity(pairing.id);
    expect(activity.map((each) => [each.tool, each.outcome])).toEqual([
      ["check_citations", "done"],
      ["cite", "done"],
      ["search", "done"],
      ["search", "done"],
    ]);
    expect(activity.at(-1)).toMatchObject({
      summary: "spring tides new moon",
      documentIds: [tides.id],
      effects: [{ action: "read", scope: { kind: "documents" } }],
    });
  });

  // protects=a draft of any length is checked linearly, never holding up the app; fails_when=a long run of full stops or spaces with no Citation after it backtracks quadratically
  it("check a draft as long as they may send at once, however its full stops and spaces run", async () => {
    const { launch } = await pairedToCoast();
    const agent = await connectLegacyAgent(launch);
    const runBatch = async (texts: readonly string[]) => {
      const started = performance.now();
      let last: { uncited: string[] } = { uncited: [] };
      for (const text of texts) {
        last = structured<{ uncited: string[] }>(
          await agent.callTool({ name: "check_citations", arguments: { text } }),
        );
      }
      return { ms: performance.now() - started, last };
    };
    const cases = [
      (n: number) => `Spring tides come at new and full moon${"!".repeat(n)}`,
      (n: number) =>
        `Spring tides come at new and full moon${" ".repeat(n)}and neap tides between.`,
    ];
    for (const make of cases) {
      const quarter = make(24_000);
      const whole = make(96_000);
      // Warm up, then compare four 24k drafts against one 96k draft (same total chars), best of three.
      await runBatch([quarter]);
      const shortSamples: number[] = [];
      const longSamples: number[] = [];
      let checked: { uncited: string[] } = { uncited: [] };
      for (let i = 0; i < 3; i += 1) {
        shortSamples.push((await runBatch([quarter, quarter, quarter, quarter])).ms);
        const longRun = await runBatch([whole]);
        longSamples.push(longRun.ms);
        checked = longRun.last;
      }
      // Linearly, one 96k call does the same work as four 24k calls; quadratic backtracking scales 4×+.
      expect(Math.min(...longSamples)).toBeLessThan(Math.min(...shortSamples) * 2.5);
      expect(checked.uncited[0]).toMatch(/^Spring tides come at new and full moon/);
    }
  });

  it("cite a quote copied from a Passage, and give none for a quote that isn't there", async () => {
    const { launch } = await pairedToCoast();
    const agent = await connectLegacyAgent(launch);
    const [passage] = structured<SearchOut>(
      await agent.callTool({ name: "search", arguments: { query: "neap tides" } }),
    ).passages;
    if (!passage) throw new Error("Nothing was found.");

    const cited = structured<{
      citations: { check: string; cite: string | null; text: string | null }[];
    }>(
      await agent.callTool({
        name: "cite",
        arguments: {
          citations: [
            { passageId: passage.passageId, quote: "Their range is the smallest of the month." },
            { passageId: passage.passageId, quote: "Neap tides happen only in winter." },
          ],
        },
      }),
    );
    expect(cited.citations[0]).toMatchObject({ check: "found", text: null });
    expect(cited.citations[0]?.cite).toMatch(/^\[cite:[a-z0-9]{8}\]$/);
    expect(cited.citations[1]).toMatchObject({ check: "not-found", cite: null });
    expect(cited.citations[1]?.text).toContain("Neap tides come at the first and third quarters");

    const read = structured<{ passages: { passageId: string; text: string }[] }>(
      await agent.callTool({ name: "read_passages", arguments: { passageId: passage.passageId } }),
    );
    expect(read.passages.map((each) => each.passageId)).toEqual([passage.passageId]);
  });

  it("read the User's own workings but never cite them: no Citation for a quote, until the User cites them again", async () => {
    const { core, launch, tides } = await pairedToCoast();
    const agent = await connectLegacyAgent(launch);
    await core.setNotCited(tides.id, true);

    const [passage] = structured<SearchOut>(
      await agent.callTool({ name: "search", arguments: { query: "neap tides" } }),
    ).passages;
    expect(passage).toMatchObject({ documentId: tides.id });
    expect(passage?.text).toContain("Neap tides come at the first and third quarters");

    const read = structured<{ passages: { text: string }[] }>(
      await agent.callTool({
        name: "read_passages",
        arguments: { passageId: passage?.passageId },
      }),
    );
    expect(read.passages[0]?.text).toContain("Neap tides come at the first and third quarters");

    const refused = await agent.callTool({
      name: "cite",
      arguments: {
        citations: [
          { passageId: passage?.passageId, quote: "Their range is the smallest of the month." },
        ],
      },
    });
    expect(refused.isError).toBe(true);
    expect(resultText(refused)).toMatch(/own working file/);

    await core.setNotCited(tides.id, false);
    const [again] = structured<SearchOut>(
      await agent.callTool({ name: "search", arguments: { query: "neap tides" } }),
    ).passages;
    const { citations } = structured<{ citations: { cite: string | null }[] }>(
      await agent.callTool({
        name: "cite",
        arguments: {
          citations: [
            { passageId: again?.passageId, quote: "Their range is the smallest of the month." },
          ],
        },
      }),
    );
    expect(citations[0]?.cite).toMatch(/^\[cite:[a-z0-9]{8}\]$/);
  });

  it("are refused outside their Folders", async () => {
    const { core, launch, budget, finance, coast } = await pairedToCoast();
    const agent = await connectLegacyAgent(launch);

    const found = structured<SearchOut>(
      await agent.callTool({ name: "search", arguments: { query: "harbour budget dredging" } }),
    );
    expect(found.passages.map((each) => each.documentId)).not.toContain(budget.id);

    const elsewhere = await agent.callTool({
      name: "search",
      arguments: { query: "budget", folderIds: [finance.id] },
    });
    expect(elsewhere.isError).toBe(true);
    expect(resultText(elsewhere)).toMatch(/isn’t shared with this agent/);

    const fromStart = await agent.callTool({
      name: "read_passages",
      arguments: { documentId: budget.id },
    });
    expect(fromStart.isError).toBe(true);
    expect(resultText(fromStart)).toMatch(/No such passage, Document, note or Citation/);

    const listed = structured<{ folders: { id: string; name: string }[] }>(
      await agent.callTool({ name: "list_minds", arguments: {} }),
    );
    expect(listed.folders.map((each) => each.id)).toEqual([coast.id]);

    // A new pairing reads nothing until the User picks its Folders.
    const second = await core.connectAgent({ name: "Cursor" });
    const unscoped = await connectLegacyAgent(second.launch);
    const nothing = await unscoped.callTool({ name: "search", arguments: { query: "tides" } });
    expect(nothing.isError).toBe(true);
    expect(resultText(nothing)).toMatch(/can’t read any Documents yet/);
  });

  it("approves a walled Folder alone, but never beside another Folder", async () => {
    const { core, launch, coast, finance, budget, pairing } = await pairedToCoast();
    await core.updateLibraryGroup(coast.id, {
      name: coast.name,
      description: coast.description,
      keepInside: true,
    });
    await expect(
      core.updateAgent(pairing.id, { folderIds: [coast.id, finance.id] }),
    ).rejects.toThrow(
      "Coast keeps its work inside it, so it can’t share an agent with other Folders",
    );
    await core.updateSettings({ user: { language: "zh-CN" } });
    await expect(
      core.updateAgent(pairing.id, { folderIds: [coast.id, finance.id] }),
    ).rejects.toThrow("“Coast”只在本文件夹内工作，不能和其他文件夹共用一个智能体");
    await core.updateSettings({ user: { language: "en" } });
    const own = await core.createMind({ title: "Coast note", folderId: coast.id });
    const other = await core.createMind({ title: "Finance note", folderId: finance.id });
    const agent = await connectLegacyAgent(launch);

    const listed = structured<{ folders: { id: string; minds: { id: string }[] }[] }>(
      await agent.callTool({ name: "list_minds", arguments: {} }),
    );
    expect(listed.folders.map((folder) => folder.id)).toEqual([coast.id]);
    expect(listed.folders[0]?.minds.map((mind) => mind.id)).toEqual([own.id]);

    const found = structured<SearchOut>(
      await agent.callTool({ name: "search", arguments: { query: "harbour budget" } }),
    );
    expect(found.passages.map((passage) => passage.documentId)).not.toContain(budget.id);
    const outside = await agent.callTool({ name: "read_mind", arguments: { mindId: other.id } });
    expect(outside.isError).toBe(true);
    expect(resultText(outside)).toMatch(/No such passage, Document, note or Citation/);
  });

  it("reads the Folder it is paired to inside a wall, never its sibling, and the whole wall when that is paired", async () => {
    const { core } = await startAgentsCore(replyingModel());
    const sources = await createSourceFolder();
    const [drafts, filed] = await addAndProcess(core, [
      await writeSourceFile(
        sources,
        "Drafts.md",
        "# Drafts\n\nThe harbour lease draft runs to forty pages.\n",
      ),
      await writeSourceFile(
        sources,
        "Filed.md",
        "# Filed\n\nThe harbour notice was served in June.\n",
      ),
    ]);
    if (!drafts || !filed) throw new Error("The Documents weren't added.");
    const client = await core.createLibraryGroup({ name: "Client A", description: "One client." });
    await core.updateLibraryGroup(client.id, {
      name: client.name,
      description: client.description,
      keepInside: true,
    });
    const draftsFolder = await core.createLibraryGroup({
      name: "Drafts",
      description: "",
      parentId: client.id,
    });
    const filedFolder = await core.createLibraryGroup({
      name: "Filed",
      description: "",
      parentId: client.id,
    });
    await core.assignDocumentGroup(drafts.id, draftsFolder.id);
    await core.assignDocumentGroup(filed.id, filedFolder.id);
    await core.setAgentsEnabled(true);

    // Paired to one Folder inside the wall: what it names, and never its sibling.
    const inside = await core.connectAgent({
      name: "Claude Code",
      folderIds: [draftsFolder.id],
    });
    const agent = await connectLegacyAgent(inside.launch);
    const listed = structured<{
      folders: { id: string; name: string; documents: number; minds: unknown[] }[];
    }>(await agent.callTool({ name: "list_minds", arguments: {} }));
    expect(listed.folders).toEqual([
      {
        id: draftsFolder.id,
        name: "Drafts",
        documents: 1,
        parts: 1,
        tokens: expect.any(Number),
        documentList: [{ id: drafts.id, name: drafts.name, kind: "markdown" }],
        minds: [],
      },
    ]);
    const found = structured<SearchOut>(
      await agent.callTool({ name: "search", arguments: { query: "harbour" } }),
    );
    expect([...new Set(found.passages.map((passage) => passage.documentId))]).toEqual([drafts.id]);
    const sibling = await agent.callTool({
      name: "read_passages",
      arguments: { documentId: filed.id },
    });
    expect(sibling.isError).toBe(true);

    // Paired to the wall itself: what it names, and the Folders inside it.
    const whole = await core.connectAgent({ name: "Codex", folderIds: [client.id] });
    const wallAgent = await connectLegacyAgent(whole.launch);
    const wholeListed = structured<{
      folders: { id: string; name: string; documents: number; minds: unknown[] }[];
    }>(await wallAgent.callTool({ name: "list_minds", arguments: {} }));
    // The wall and the Folders inside it, each with what is filed in it (#3394).
    expect(wholeListed.folders).toEqual([
      { id: client.id, name: "Client A", documents: 0, documentList: [], minds: [] },
      {
        id: draftsFolder.id,
        name: "Drafts",
        path: "Client A / Drafts",
        documents: 1,
        parts: 1,
        tokens: expect.any(Number),
        documentList: [{ id: drafts.id, name: drafts.name, kind: "markdown" }],
        minds: [],
      },
      {
        id: filedFolder.id,
        name: "Filed",
        path: "Client A / Filed",
        documents: 1,
        parts: 1,
        tokens: expect.any(Number),
        documentList: [{ id: filed.id, name: filed.name, kind: "markdown" }],
        minds: [],
      },
    ]);
    const wholeFound = structured<SearchOut>(
      await wallAgent.callTool({ name: "search", arguments: { query: "harbour" } }),
    );
    expect([...new Set(wholeFound.passages.map((passage) => passage.documentId))].sort()).toEqual(
      [drafts.id, filed.id].sort(),
    );
  });

  it("never reads the wall inside the wall it is paired to, and refuses two Folders behind one wall", async () => {
    const { core } = await startAgentsCore(replyingModel());
    const sources = await createSourceFolder();
    const [harbour, moon] = await addAndProcess(core, [
      await writeSourceFile(sources, "Harbour.md", "# Harbour\n\nThe harbour wall holds.\n"),
      await writeSourceFile(sources, "Moon.md", "# Moon\n\nThe harbour at night.\n"),
    ]);
    if (!harbour || !moon) throw new Error("The Documents weren't added.");
    const clientA = await core.createLibraryGroup({ name: "Client A", description: "" });
    const clientB = await core.createLibraryGroup({ name: "Client B", description: "" });
    for (const folder of [clientA, clientB])
      await core.updateLibraryGroup(folder.id, {
        name: folder.name,
        description: folder.description,
        keepInside: true,
      });
    const drafts = await core.createLibraryGroup({
      name: "Drafts",
      description: "",
      parentId: clientB.id,
    });
    await core.assignDocumentGroup(harbour.id, clientA.id);
    await core.assignDocumentGroup(moon.id, drafts.id);
    await core.updateLibraryGroup(clientB.id, {
      name: clientB.name,
      description: clientB.description,
      keepInside: true,
      parentId: clientA.id,
    });
    await core.setAgentsEnabled(true);

    // Paired to the outer wall: its own Documents, never the inner wall's.
    const outer = await core.connectAgent({ name: "Claude Code", folderIds: [clientA.id] });
    const agent = await connectLegacyAgent(outer.launch);
    const listed = structured<{
      folders: { id: string; name: string; documents: number; minds: unknown[] }[];
    }>(await agent.callTool({ name: "list_minds", arguments: {} }));
    // The inner wall's Moon is neither counted nor named.
    expect(listed.folders).toEqual([
      {
        id: clientA.id,
        name: "Client A",
        documents: 1,
        parts: 1,
        tokens: expect.any(Number),
        documentList: [{ id: harbour.id, name: harbour.name, kind: "markdown" }],
        minds: [],
      },
    ]);
    const found = structured<SearchOut>(
      await agent.callTool({ name: "search", arguments: { query: "harbour" } }),
    );
    expect([...new Set(found.passages.map((passage) => passage.documentId))]).toEqual([harbour.id]);
    const inner = await agent.callTool({
      name: "read_passages",
      arguments: { documentId: moon.id },
    });
    expect(inner.isError).toBe(true);

    // Two Folders behind one wall would read nothing together, so they are refused.
    await expect(
      core.connectAgent({ name: "Codex", folderIds: [drafts.id, clientB.id] }),
    ).rejects.toThrow(/keeps its work inside it/);
    const filed = await core.createLibraryGroup({
      name: "Filed",
      description: "",
      parentId: clientB.id,
    });
    await expect(
      core.connectAgent({ name: "Cursor", folderIds: [drafts.id, filed.id] }),
    ).rejects.toThrow(/keeps its work inside it/);
  });

  it("refuses an explicitly named Folder that a wall removed from an existing pairing", async () => {
    const { core } = await startAgentsCore(replyingModel());
    const { coast, finance } = await withLibrary(core);
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      folderIds: [coast.id, finance.id],
    });
    await core.updateLibraryGroup(coast.id, {
      name: coast.name,
      description: coast.description,
      keepInside: true,
    });
    const agent = await connectLegacyAgent(launch);

    const outside = await agent.callTool({
      name: "search",
      arguments: { query: "harbour", folderIds: [coast.id] },
    });

    expect(outside.isError).toBe(true);
    expect(resultText(outside)).toMatch(/keeps its work inside it/);
  });

  it("are refused at once after unpairing, and their connection closes", async () => {
    const { core, launch, pairing } = await pairedToCoast();
    const agent = await connectLegacyAgent(launch);
    const closed = new Promise<void>((resolve) => {
      agent.onclose = () => resolve();
    });

    await core.disconnectAgent(pairing.id);
    await closed;
    expect((await core.getAgents()).pairings).toEqual([]);

    await expect(connectLegacyAgent(launch)).rejects.toThrow(/no longer connected/);
    await expect(core.getAgentLaunch(pairing.id)).rejects.toThrow();
  });

  // protects=unpairing ends at once for an agent on the current protocol that listens for its Tool list to change, as Claude Code does; fails_when=closing its connection waits on a message to a socket already gone
  it("unpair at once while the agent listens for its Tool list to change", async () => {
    const { core, launch, pairing } = await pairedToCoast();
    const agent = await connectModernAgent(launch, () => undefined);
    await agent.callTool({ name: "search", arguments: { query: "tides" } });

    await core.disconnectAgent(pairing.id);
    expect((await core.getAgents()).pairings).toEqual([]);
  });

  it("are paused in Local mode, and refused while connecting agents is off", async () => {
    const { core, launch, pairing } = await pairedToCoast();
    const agent = await connectLegacyAgent(launch);

    await core.setLocalOnly(true);
    expect((await core.getAgents()).paused).toBe("local-mode");
    // Every Tool, `ask` too: nothing is read, and no Question goes to any model.
    const calls: Record<string, Record<string, unknown>> = {
      search: { query: "tides" },
      read_passages: { documentId: "any" },
      cite: { citations: [{ passageId: "any", quote: "Spring tides" }] },
      check_citations: { text: "Spring tides [cite:abcdefgh]." },
      show_citation: { cite: "[cite:abcdefgh]" },
      list_minds: {},
      read_mind: { mindId: "any" },
      ask: { question: "When are spring tides?" },
    };
    for (const [name, args] of Object.entries(calls)) {
      const paused = await agent.callTool({ name, arguments: args });
      expect(paused.isError, name).toBe(true);
      expect(resultText(paused), name).toMatch(/Agents are paused/);
    }

    await core.setLocalOnly(false);
    const resumed = await agent.callTool({ name: "search", arguments: { query: "tides" } });
    expect(resumed.isError ?? false).toBe(false);

    const activity = await core.listAgentActivity(pairing.id);
    expect(activity.filter((each) => each.problem === "local-mode")).toHaveLength(
      Object.keys(calls).length,
    );

    // Turned off: the listener goes, and the connection with it.
    await core.setAgentsEnabled(false);
    await expect(connectLegacyAgent(launch)).rejects.toThrow(/IncarnaMind isn't open/);
  });

  it("listen once however quickly connecting agents is turned on and off", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { core, launch } = await pairedToCoast();
    await Promise.all([
      core.setAgentsEnabled(false),
      core.setAgentsEnabled(true),
      core.setAgentsEnabled(true),
    ]);
    const agent = await connectLegacyAgent(launch);
    const found = await agent.callTool({ name: "search", arguments: { query: "tides" } });
    expect(found.isError ?? false).toBe(false);
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });

  it("holds an agent’s scoped Folder and Tag suggestions until confirmation", async () => {
    const { core, launch, tides, budget, coast, finance } = await pairedToCoast(
      replyingModel(),
      ORGANIZE_ON,
    );
    const shore = await core.createLibraryGroup({
      name: "Shore",
      description: "Tides and waves",
      parentId: coast.id,
    });
    const privateTag = await core.createTag({ name: "Budget cycle" });
    await core.addDocumentTag(budget.id, privateTag.id);
    const agent = await connectLegacyAgent(launch);
    const list = async () =>
      structured<SortingBatch>(await agent.callTool({ name: "list_sorting", arguments: {} }));
    const batch = await list();
    expect(batch.folders.map((f) => f.id).sort()).toEqual([coast.id, shore.id].sort());
    expect(batch.documents.map((d) => d.id)).toEqual([tides.id]);
    expect(batch.documents[0]?.text).toContain(SPRING);
    expect(batch.tags.map((t) => t.id)).not.toContain(privateTag.id);
    const tag = batch.tags[0];
    if (!tag || !batch.documents[0]) throw new Error("Expected sorting choices");
    const proposal = {
      documentId: tides.id,
      version: batch.documents[0].version,
      folderId: shore.id,
      tagIds: [tag.id],
    };
    const submit = (proposals: (typeof proposal)[]) =>
      agent.callTool({ name: "propose_sorting", arguments: { proposals } });
    for (const change of [
      { folderId: finance.id },
      { tagIds: [privateTag.id] },
      { documentId: budget.id },
      { version: "old" },
    ]) {
      expect((await submit([{ ...proposal, ...change }])).isError).toBe(true);
    }
    expect((await submit([proposal, { ...proposal, documentId: budget.id }])).isError).toBe(true);
    expect((await core.getOrganizeReview()).items).toEqual([]);
    const before = await core.listDocuments();
    expect(structured(await submit([proposal]))).toEqual({ waiting: 1 });
    expect((await submit([proposal])).isError).toBe(true);
    expect((await list()).documents).toEqual([]);
    const { items } = await core.getOrganizeReview();
    const item = items[0];
    if (!item) throw new Error("Expected a suggestion");
    expect(items).toHaveLength(1);
    expect(item).toMatchObject({
      origin: "agent",
      agent: "Claude Code",
      documentId: tides.id,
      placement: { kind: "folder", folderId: shore.id },
      tags: [{ name: tag.name }],
    });
    expect((await core.listDocuments()).find((d) => d.id === tides.id)?.tags).toEqual(
      before.find((d) => d.id === tides.id)?.tags,
    );
    const folder = async () =>
      (await core.getLibrary()).assignments.find((a) => a.documentId === tides.id)?.groupId;
    expect(await folder()).toBe(coast.id);
    const dismissed = await core.discardOrganizeReview([item.id]);
    expect(await folder()).toBe(coast.id);
    expect((await list()).documents).toEqual([]);
    if (!dismissed) throw new Error("Expected a discarded suggestion");
    await core.restoreDiscardedOrganizeReview(dismissed);
    await core.confirmOrganizeReview([item.id]);
    expect(await folder()).toBe(shore.id);
    expect((await core.listDocuments()).find((d) => d.id === tides.id)?.tags).toHaveLength(1);
    expect((await list()).documents).toEqual([]);
  });

  it("shares custom Tag names with an earlier connection only after the User allows it", async () => {
    const { core, dataDir, pairing, launch, tides, budget } = await pairedToCoast(
      replyingModel(),
      ORGANIZE_ON,
    );
    const shared = await core.createTag({ name: "Estuary fieldwork" });
    const hidden = await core.createTag({ name: "Fiscal forecast" });
    await core.addDocumentTag(tides.id, shared.id);
    await core.addDocumentTag(budget.id, hidden.id);
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    try {
      db.run("UPDATE agent_pairings SET share_tag_names = 0 WHERE id = ?", [pairing.id]);
    } finally {
      db.close();
    }
    const agent = await connectLegacyAgent(launch);
    const list = async () =>
      structured<SortingBatch>(await agent.callTool({ name: "list_sorting", arguments: {} }));
    const legacy = await list();
    expect(legacy.tags.every((t) => t.id.startsWith("kind:"))).toBe(true);
    const doc = legacy.documents[0];
    if (!doc) throw new Error("Expected a waiting Document");
    const useTag = (tagId: string) =>
      agent.callTool({
        name: "propose_sorting",
        arguments: { proposals: [{ documentId: doc.id, version: doc.version, tagIds: [tagId] }] },
      });
    expect((await useTag(shared.id)).isError).toBe(true);
    expect((await core.updateAgent(pairing.id, { name: "My helper" })).tagNamesNotShared).toBe(
      true,
    );
    await core.updateAgent(pairing.id, { shareTagNames: true });
    const renewed = await list();
    expect(renewed.tags).toContainEqual({ id: shared.id, name: shared.name });
    expect(renewed.tags.map((t) => t.id)).not.toContain(hidden.id);
    expect((await useTag(hidden.id)).isError).toBe(true);
  });

  // protects=top-level proposed Folders stay top-level when reused for a Document already in a Folder, list_sorting never writes Suggestions, deleted cursors resume at the next Document, omitted Documents stop retrying after MAX_OMISSIONS and reset on a new request, and an empty sample pool advances to unsampled Documents (#2737); fails_when=a top-level offer nests under a Document's current Folder, list_sorting writes Suggestions, a deleted cursor restarts from the start, an abandoned request hides Documents from the next request, or an empty sample pool stalls
  it("keeps list_sorting read-only, preserves top-level offered Folder parentId, and resumes past deleted cursors", async () => {
    const { core } = await startAgentsCore(replyingModel(), ORGANIZE_ON, { modelSetUp: false });
    const sources = await createSourceFolder();
    const existingFolder = await core.createLibraryGroup({ name: "Inbox", description: "" });
    const files: string[] = [];
    for (let at = 1; at <= 205; at++) {
      files.push(
        await writeSourceFile(
          sources,
          `Dock ${String(at).padStart(3, "0")}.md`,
          `# Dock ${at}\n\n${"harbour quay breakwater tide gauge mooring seawall ".repeat(6)}item ${at}.`,
        ),
      );
    }
    await addAndProcess(core, files, 180_000);
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({ name: "Claude Code", folderIds: [ALL_SHARED_ID] });
    const agent = await connectLegacyAgent(launch);

    const sampleDocs: SortingBatch["documents"] = [];
    let after: string | undefined;
    for (let page = 0; page < 5; page++) {
      const batch = structured<SortingBatch>(
        await agent.callTool({ name: "list_sorting", arguments: after ? { after } : {} }),
      );
      sampleDocs.push(...batch.documents);
      if (batch.next === null) break;
      after = batch.next;
    }
    expect(sampleDocs).toHaveLength(SORTING_MOST);
    const sampleIds = new Set(sampleDocs.map((d) => d.id));

    // Submit fewer than half the sample so propagation does not run; next list_sorting stays read-only.
    const first = sampleDocs[0];
    if (!first) throw new Error("Expected a sampled Document.");
    await agent.callTool({
      name: "propose_sorting",
      arguments: {
        proposals: [{ documentId: first.id, version: first.version, newFolder: "Top harbour" }],
      },
    });
    const beforeList = (await core.getOrganizeReview()).items.length;
    const round2 = structured<SortingBatch>(
      await agent.callTool({ name: "list_sorting", arguments: {} }),
    );
    expect((await core.getOrganizeReview()).items.length).toBe(beforeList);
    // Omitted Round-1 sample Documents stay waiting so small areas can group in Round 2.
    expect(round2.total).toBe(204);

    // File one unsampled Document from Round 2 into Inbox as the User; still waiting for Tags.
    const inInbox = round2.documents.find((d) => !sampleIds.has(d.id));
    if (!inInbox) throw new Error("Expected an unsampled Document in Round 2.");
    await core.assignDocumentGroup(inInbox.id, existingFolder.id);
    const round2Fresh = structured<SortingBatch>(
      await agent.callTool({ name: "list_sorting", arguments: {} }),
    );

    // Offered top-level Folder picked for a Document in Inbox stays top-level (parentId: null).
    const offered = round2Fresh.folders.find((f) => f.name === "Top harbour");
    const inboxRow = round2Fresh.documents.find((d) => d.id === inInbox.id);
    expect(offered).toBeDefined();
    expect(inboxRow?.folderId).toBe(existingFolder.id);
    if (!offered || !inboxRow) throw new Error("Expected offered Folder and Inbox row.");
    await agent.callTool({
      name: "propose_sorting",
      arguments: {
        proposals: [{ documentId: inboxRow.id, version: inboxRow.version, folderId: offered.id }],
      },
    });
    const review = await core.getOrganizeReview();
    expect(
      review.folders.filter((f) => f.name === "Top harbour").every((f) => f.parentId === null),
    ).toBe(true);
    expect(review.items.find((i) => i.documentId === inboxRow.id)?.placement).toEqual({
      kind: "newFolder",
      newFolderId: offered.id,
    });

    // Omitted unfiled Documents move behind fresh Documents so strays don't block progress, and a
    // fresh request without submitting resets omissions so they return to the front.
    const round2Ids = new Set(round2Fresh.documents.map((d) => d.id));
    const round3 = structured<SortingBatch>(
      await agent.callTool({ name: "list_sorting", arguments: {} }),
    );
    expect(round3.total).toBe(203);
    expect(round3.documents.some((d) => round2Ids.has(d.id))).toBe(false);
    const restarted = structured<SortingBatch>(
      await agent.callTool({ name: "list_sorting", arguments: {} }),
    );
    expect(restarted.total).toBe(203);
    expect(restarted.documents.some((d) => round2Ids.has(d.id))).toBe(true);

    // Empty sample-pool recovery: if every sampled Document leaves the waiting set before
    // propagation while unsampled Documents still wait, list_sorting advances past the sample.
    const { launch: launch2 } = await core.connectAgent({
      name: "Second Agent",
      folderIds: [ALL_SHARED_ID],
    });
    const agent2 = await connectLegacyAgent(launch2);
    const sample2: SortingBatch["documents"] = [];
    let after2: string | undefined;
    for (let page = 0; page < 5; page++) {
      const batch = structured<SortingBatch>(
        await agent2.callTool({ name: "list_sorting", arguments: after2 ? { after: after2 } : {} }),
      );
      sample2.push(...batch.documents);
      if (batch.next === null) break;
      after2 = batch.next;
    }
    expect(sample2).toHaveLength(SORTING_MOST);
    for (const doc of sample2) await core.deleteDocument(doc.id);
    const recovered = structured<SortingBatch>(
      await agent2.callTool({ name: "list_sorting", arguments: {} }),
    );
    expect(recovered.total).toBe(203 - SORTING_MOST);
    expect(recovered.documents.length).toBeGreaterThan(0);

    // Deleting a cursor Document in natural order (<= 200 Documents) resumes after its id rather than restarting at 0.
    const { core: smallCore } = await startAgentsCore(replyingModel(), ORGANIZE_ON, {
      modelSetUp: false,
    });
    const smallSources = await createSourceFolder();
    const smallFiles: string[] = [];
    for (let at = 1; at <= 41; at++) {
      smallFiles.push(
        await writeSourceFile(
          smallSources,
          `Item ${String(at).padStart(2, "0")}.md`,
          `# Item ${at}\n\n${"The quay wall inspection note lists soundings and markers. ".repeat(35)}`,
        ),
      );
    }
    await addAndProcess(smallCore, smallFiles, 60_000);
    await smallCore.setAgentsEnabled(true);
    const { launch: smallLaunch } = await smallCore.connectAgent({
      name: "Claude Code",
      folderIds: [ALL_SHARED_ID],
    });
    const smallAgent = await connectLegacyAgent(smallLaunch);
    const page1 = structured<SortingBatch>(
      await smallAgent.callTool({ name: "list_sorting", arguments: {} }),
    );
    expect(page1.next).not.toBeNull();
    const cursorId = page1.next as string;
    await smallCore.deleteDocument(cursorId);
    const page2 = structured<SortingBatch>(
      await smallAgent.callTool({ name: "list_sorting", arguments: { after: cursorId } }),
    );
    const page1Ids = new Set(page1.documents.map((d) => d.id));
    expect(page2.documents.length).toBeGreaterThan(0);
    expect(page2.documents.some((d) => page1Ids.has(d.id))).toBe(false);
  }, 180_000);

  // protects=with no Folder yet and no model set up, an agent suggests a Folder and a Tag by name; nothing is made, filed or tagged before Confirm; one name given in two calls is one Folder; a Document nothing fits gets nothing; a name the Library can't take is refused in its own form's words with nothing of the call kept; Confirm makes them and files and tags the Documents (#3610); fails_when=a new name is refused, something is made or filed before Confirm, one name gives two Folders, or a bad name fails as IncarnaMind's own error
  it("suggest new Folders and Tags by name, which Confirm alone makes", async () => {
    const { core } = await startAgentsCore(replyingModel(), ORGANIZE_ON, { modelSetUp: false });
    const sources = await createSourceFolder();
    await addAndProcess(core, [
      await writeSourceFile(
        sources,
        "Quay repair.md",
        "# Quay repair\n\nThe east quay is repaired.",
      ),
      await writeSourceFile(sources, "Dredging plan.md", "# Dredging plan\n\nDredge to 6 metres."),
      await writeSourceFile(
        sources,
        "Pier survey.md",
        "# Pier survey\n\nThe pier needs new piles.",
      ),
      await writeSourceFile(sources, "Holiday list.md", "# Holiday list\n\nSun cream and books."),
    ]);
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({ name: "Claude Code", folderIds: [ALL_SHARED_ID] });
    const agent = await connectLegacyAgent(launch);
    const batch = structured<SortingBatch>(
      await agent.callTool({ name: "list_sorting", arguments: {} }),
    );
    expect(batch.folders).toEqual([]);
    expect(batch.total).toBe(4);
    const of = (name: string) => {
      const doc = batch.documents.find((each) => each.name === name);
      if (!doc) throw new Error(`${name} isn't waiting to be organized.`);
      return { documentId: doc.id, version: doc.version };
    };
    const submit = (proposals: object[]) =>
      agent.callTool({ name: "propose_sorting", arguments: { proposals } });
    const quay = { ...of("Quay repair"), newFolder: "Harbour works", newTags: ["Quays"] };

    for (const [bad, words] of [
      [{ newFolder: " " }, translate("en", "error.folder.lengths")],
      [{ newFolder: "W".repeat(101) }, translate("en", "error.folder.lengths")],
      [{ newTags: [" "] }, translate("en", "error.tag.nameEmpty")],
      [{ folderId: "any" }, translate("en", "agents.sorting.invalid")],
    ] as const) {
      const refused = await submit([quay, { ...quay, ...of("Pier survey"), ...bad }]);
      expect(refused.isError).toBe(true);
      expect(resultText(refused)).toBe(words);
    }
    expect((await core.getOrganizeReview()).items).toEqual([]);

    expect(
      structured(
        await submit([
          quay,
          { ...of("Dredging plan"), newFolder: "harbour works " },
          of("Holiday list"),
        ]),
      ),
    ).toEqual({ waiting: 2 });
    const left = structured<SortingBatch>(
      await agent.callTool({ name: "list_sorting", arguments: {} }),
    );
    expect(left.total).toBe(2);
    expect(left.documents.map((doc) => doc.name).sort()).toEqual(["Holiday list", "Pier survey"]);
    expect(
      structured(
        await submit([{ ...of("Pier survey"), newFolder: "Harbour works", newTags: ["Quays"] }]),
      ),
    ).toEqual({ waiting: 1 });

    const review = await core.getOrganizeReview();
    expect(review.folders).toMatchObject([{ name: "Harbour works", parentId: null }]);
    const proposed = { kind: "newFolder", newFolderId: review.folders[0]?.id };
    const items = new Map(review.items.map((item) => [item.documentId, item]));
    expect(items.get(of("Quay repair").documentId)).toMatchObject({
      origin: "agent",
      agent: "Claude Code",
      placement: proposed,
      tags: [{ tagId: null, name: "Quays" }],
    });
    expect(items.get(of("Dredging plan").documentId)).toMatchObject({
      placement: proposed,
      tags: [],
    });
    expect(items.get(of("Pier survey").documentId)?.placement).toEqual(proposed);
    expect(items.has(of("Holiday list").documentId)).toBe(false);
    expect((await core.getLibrary()).groups).toEqual([]);
    expect((await core.listTags()).map((tag) => tag.name)).not.toContain("Quays");
    expect((await core.getLibrary()).assignments.every((each) => each.groupId === null)).toBe(true);

    await core.confirmOrganizeReview(review.items.map((item) => item.id));
    const { groups, assignments } = await core.getLibrary();
    expect(groups).toMatchObject([{ name: "Harbour works", parentId: null }]);
    const filed = assignments.filter((each) => each.groupId === groups[0]?.id);
    expect(filed.map((each) => each.documentId).sort()).toEqual(
      [of("Quay repair"), of("Dredging plan"), of("Pier survey")]
        .map((each) => each.documentId)
        .sort(),
    );
    const tag = (await core.listTags()).find((each) => each.name === "Quays");
    const tagged = (await core.listDocuments()).filter((doc) =>
      doc.tags.some((each) => each.tagId === tag?.id),
    );
    expect(tagged.map((doc) => doc.name).sort()).toEqual(["Pier survey", "Quay repair"]);
  });

  // protects=a ten-Document Library comes whole in one list_sorting answer and one propose_sorting call takes a Suggestion for each, so no group is split across pages or calls by a count of eight and no call is refused for its size; nothing is made before Confirm (#3626); fails_when=the list pages at eight, a call for ten is refused, or a Folder is made before Confirm
  it("list a small Library in one answer, and take a Suggestion for each Document in one call", async () => {
    const { core } = await startAgentsCore(replyingModel(), ORGANIZE_ON, { modelSetUp: false });
    const sources = await createSourceFolder();
    const areas = { "Harbour works": 4, "Family health": 3, "Tax return": 3 };
    const files: string[] = [];
    for (const [area, count] of Object.entries(areas))
      for (let at = 1; at <= count; at++)
        files.push(
          await writeSourceFile(sources, `${area} ${at}.md`, `# ${area} ${at}\n\nAbout ${area}.`),
        );
    await addAndProcess(core, files);
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({ name: "Claude Code", folderIds: [ALL_SHARED_ID] });
    const agent = await connectLegacyAgent(launch);
    const batch = structured<SortingBatch>(
      await agent.callTool({ name: "list_sorting", arguments: {} }),
    );
    expect(batch.documents).toHaveLength(10);
    expect(batch).toMatchObject({ total: 10, next: null });
    const proposals = batch.documents.map((doc) => ({
      documentId: doc.id,
      version: doc.version,
      newFolder: doc.name.replace(/ \d+$/, ""),
    }));
    expect(
      structured(await agent.callTool({ name: "propose_sorting", arguments: { proposals } })),
    ).toEqual({ waiting: 10 });
    const review = await core.getOrganizeReview();
    expect(review.folders.map((folder) => folder.name).sort()).toEqual(Object.keys(areas).sort());
    expect(review.items).toHaveLength(10);
    expect((await core.getLibrary()).groups).toEqual([]);
  });

  // protects=a Library past one answer's room still pages, each answer within the size a client reads whole and saying how many wait in all, and a call past what one takes is not refused: it takes what it can and says how many to send again; nothing is made before Confirm (#3626); fails_when=an answer outgrows the bound, a page loses or repeats a Document, a large call is refused, or a Folder is made before Confirm
  it("page a large Library by size, and take what one call can of a larger one", async () => {
    const { core } = await startAgentsCore(replyingModel(), ORGANIZE_ON, { modelSetUp: false });
    const sources = await createSourceFolder();
    const long = (at: number) =>
      `# Survey ${at}\n\n${"The east quay survey records tide levels and wall cracks each week. ".repeat(40)}`;
    const files: string[] = [];
    for (let at = 1; at <= SORTING_MOST + 1; at++)
      files.push(await writeSourceFile(sources, `Survey ${at}.md`, long(at)));
    await addAndProcess(core, files, 60_000);
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({ name: "Claude Code", folderIds: [ALL_SHARED_ID] });
    const agent = await connectLegacyAgent(launch);
    const pages: SortingBatch[] = [];
    let after: string | null = "";
    while (after !== null) {
      const result = await agent.callTool({
        name: "list_sorting",
        arguments: after ? { after } : {},
      });
      expect(estimateTokens(resultText(result))).toBeLessThanOrEqual(READ_PART_TOKENS);
      const page = structured<SortingBatch>(result);
      pages.push(page);
      after = page.next;
    }
    expect(pages.length).toBeGreaterThan(1);
    expect(pages.every((page) => page.total === SORTING_MOST + 1)).toBe(true);
    const read = pages.flatMap((page) => page.documents);
    expect(new Set(read.map((doc) => doc.id)).size).toBe(SORTING_MOST + 1);
    const proposals = read.map((doc) => ({
      documentId: doc.id,
      version: doc.version,
      newFolder: "Quay surveys",
    }));
    const first = structured<{ waiting: number; left?: string }>(
      await agent.callTool({ name: "propose_sorting", arguments: { proposals } }),
    );
    expect(first).toEqual({
      waiting: SORTING_MOST,
      left: translate("en", "agents.sorting.left.one", { total: SORTING_MOST + 1 }),
    });
    expect(
      structured(
        await agent.callTool({
          name: "propose_sorting",
          arguments: { proposals: proposals.slice(SORTING_MOST) },
        }),
      ),
    ).toEqual({ waiting: 1 });
    expect((await core.getOrganizeReview()).items).toHaveLength(SORTING_MOST + 1);
    expect((await core.getLibrary()).groups).toEqual([]);
  }, 120_000);

  // protects=past LARGE_SORTING_FROM (200) Documents, list_sorting serves a proportional 40-Document sample within READ_PART_TOKENS, propagates unanimous clear Folder placements locally as IncarnaMind's own Suggestions with zero copied Tags and never touching User-filed Documents, exposes scoped proposed Folders in Round 2 (never across another pairing's wall), serves copied rows in compact batches so the model assigns their kind Tags while preserving origin="library" and suggested Folders, makes a single requested Document reachable via read_request, never returns an empty page while unsampled Documents wait, and Confirm + one Undo reverts Folders and Tags cleanly (#2737); fails_when=large Libraries copy Tags in code, attribute copied Folders to the agent, refile a User-filed Document, leak proposed Folders across pairings, hide a requested single Document, stall on an empty sample pool, create Folders before Confirm, or fail clean Undo
  it("sample, propagate clear Folders, tag copied rows via model batches, respect requested scope, and undo cleanly past 200 Documents", async () => {
    const { core } = await startAgentsCore(replyingModel(), ORGANIZE_ON, { modelSetUp: false });
    const sources = await createSourceFolder();
    const privateFolder = await core.createLibraryGroup({
      name: "Private wall",
      description: "",
    });
    await core.updateLibraryGroup(privateFolder.id, {
      name: privateFolder.name,
      description: "",
      keepInside: true,
    });
    const userKeptFolder = await core.createLibraryGroup({
      name: "User kept",
      description: "",
    });
    const themes = [
      {
        prefix: "Harbour",
        folder: "Harbour works",
        kind: "kind:report",
        body: "harbour quay breakwater dredging tide gauge beacon pier mooring vessel berth seawall",
      },
      {
        prefix: "Orchard",
        folder: "Orchard care",
        kind: "kind:paper",
        body: "orchard apple pruning grafting blossom cider rootstock trellis frost harvest irrigation",
      },
      {
        prefix: "Bakery",
        folder: "Bakery ledger",
        kind: "kind:invoice",
        body: "bakery sourdough yeast flour oven fermentation rye brioche pastry dough hearth",
      },
    ];
    const files: string[] = [];
    // 66 * 3 = 198 themed docs + 2 boundary + 4 strays + 1 user-filed (Harbour 66) = 204 waiting (> 200).
    for (const theme of themes) {
      for (let at = 1; at <= 66; at++) {
        files.push(
          await writeSourceFile(
            sources,
            `${theme.prefix} ${at}.md`,
            `# ${theme.prefix} ${at}\n\n${`${theme.body} item${at}. `.repeat(8)}`,
          ),
        );
      }
    }
    files.push(
      await writeSourceFile(
        sources,
        "Harbour 67.md",
        "# Harbour 67\n\nharbour quay breakwater orchard apple pruning blossom tide gauge harvest",
      ),
      await writeSourceFile(
        sources,
        "Bakery 67.md",
        "# Bakery 67\n\nbakery sourdough flour harbour quay mooring vessel yeast oven seawall",
      ),
    );
    for (let at = 1; at <= 4; at++) {
      files.push(
        await writeSourceFile(
          sources,
          `Stray ${at}.md`,
          `# Stray ${at}\n\nMiscellaneous personal memo ${at} about stargazing and comet trails.`,
        ),
      );
    }
    const wallFile = await writeSourceFile(
      sources,
      "Walled note.md",
      "# Walled secret\n\nConfidential walled project budget.",
    );
    await addAndProcess(core, [...files, wallFile], 180_000);
    const allDocs = await core.listDocuments();
    const walledDoc = allDocs.find((d) => d.name === "Walled note");
    const userFiledDoc = allDocs.find((d) => d.name === "Harbour 66");
    const singleTargetDoc = allDocs.find((d) => d.name === "Stray 4");
    if (!walledDoc || !userFiledDoc || !singleTargetDoc)
      throw new Error("Missing walled, user-filed, or target Document");
    await core.assignDocumentGroup(walledDoc.id, privateFolder.id);
    await core.assignDocumentGroup(userFiledDoc.id, userKeptFolder.id);

    await core.setAgentsEnabled(true);
    const mainConn = await core.connectAgent({ name: "Claude Code", folderIds: [ALL_SHARED_ID] });
    const { launch: wallLaunch } = await core.connectAgent({
      name: "Walled Agent",
      folderIds: [privateFolder.id],
    });
    const agent = await connectLegacyAgent(mainConn.launch);
    const walledAgent = await connectLegacyAgent(wallLaunch);

    // 1. Requested single-Document organize reaches that Document directly without large-Library sampling.
    const targetedConn = await core.connectAgent({
      name: "Targeted Agent",
      folderIds: [ALL_SHARED_ID],
    });
    await core.askAgent({
      pairingId: targetedConn.pairing.id,
      mindId: null,
      ask: { kind: "organize", target: { ids: [singleTargetDoc.id] } },
      openChat: true,
    });
    const targetedAgent = await connectLegacyAgent(targetedConn.launch);
    await targetedAgent.callTool({ name: "read_request", arguments: {} });
    const targetedBatch = structured<SortingBatch>(
      await targetedAgent.callTool({ name: "list_sorting", arguments: {} }),
    );
    expect(targetedBatch.documents.map((d) => d.id)).toEqual([singleTargetDoc.id]);
    expect(targetedBatch.total).toBe(1);
    expect(targetedBatch.next).toBeNull();
    // An empty list_sorting does not clear the requested target and widen scope to unrelated Documents.
    const targetedDoc = targetedBatch.documents[0];
    const targetedTag = targetedBatch.tags[0];
    if (!targetedDoc || !targetedTag) throw new Error("Expected targeted Document and Tag.");
    const targetedSubmit = await targetedAgent.callTool({
      name: "propose_sorting",
      arguments: {
        proposals: [
          { documentId: targetedDoc.id, version: targetedDoc.version, tagIds: [targetedTag.id] },
        ],
      },
    });
    expect(targetedSubmit.isError).not.toBe(true);
    expect(
      structured<SortingBatch>(
        await targetedAgent.callTool({ name: "list_sorting", arguments: {} }),
      ).documents,
    ).toEqual([]);
    expect(
      structured<SortingBatch>(
        await targetedAgent.callTool({ name: "list_sorting", arguments: {} }),
      ).documents,
    ).toEqual([]);
    const singleItem = (await core.getOrganizeReview()).items.find(
      (i) => i.documentId === singleTargetDoc.id,
    );
    if (singleItem) await core.discardOrganizeReview([singleItem.id]);

    // 2. Whole-Library (> 200 Documents) serves a proportional 40-Document sample in Round 1.
    const round1Docs: SortingBatch["documents"] = [];
    let after: string | undefined;
    for (let page = 0; page < 5; page++) {
      const res = await agent.callTool({
        name: "list_sorting",
        arguments: after ? { after } : {},
      });
      expect(estimateTokens(resultText(res))).toBeLessThanOrEqual(READ_PART_TOKENS);
      const batch = structured<SortingBatch>(res);
      expect(batch.total).toBe(203);
      round1Docs.push(...batch.documents);
      if (batch.next === null) break;
      after = batch.next;
    }
    expect(round1Docs).toHaveLength(SORTING_MOST);

    const themeFor = (name: string) => themes.find((t) => name.startsWith(t.prefix));
    const round1Proposals = round1Docs.flatMap((doc) => {
      if (doc.id === userFiledDoc.id) return [];
      const theme = themeFor(doc.name);
      return theme
        ? [
            {
              documentId: doc.id,
              version: doc.version,
              newFolder: theme.folder,
              tagIds: [theme.kind],
            },
          ]
        : [];
    });
    const taken1 = structured<{ waiting: number; left?: string }>(
      await agent.callTool({ name: "propose_sorting", arguments: { proposals: round1Proposals } }),
    );
    expect(taken1.waiting).toBeGreaterThan(round1Proposals.length);
    const reviewAfterRound1 = await core.getOrganizeReview();
    const copiedAfterRound1 = reviewAfterRound1.items.filter((i) => i.origin === "library");
    expect(copiedAfterRound1.length).toBeGreaterThan(0);
    // Copied rows start with IncarnaMind's origin, zero copied Tags, and never touch User-filed Docs.
    expect(copiedAfterRound1.every((i) => i.agent === undefined && i.tags.length === 0)).toBe(true);
    expect(copiedAfterRound1.some((i) => i.documentId === userFiledDoc.id)).toBe(false);
    expect((await core.getLibrary()).groups.map((g) => g.id).sort()).toEqual(
      [privateFolder.id, userKeptFolder.id].sort(),
    );

    // Walled pairing never sees or accepts proposed Folders from outside its scope.
    const wallBatch = structured<SortingBatch>(
      await walledAgent.callTool({ name: "list_sorting", arguments: {} }),
    );
    expect(wallBatch.folders.map((f) => f.id)).toEqual([privateFolder.id]);
    const outsideOffered = reviewAfterRound1.folders[0];
    const walledItem = wallBatch.documents[0];
    if (!outsideOffered || !walledItem) throw new Error("Expected outside offer and walled doc.");
    const refusedCrossWall = await walledAgent.callTool({
      name: "propose_sorting",
      arguments: {
        proposals: [
          { documentId: walledItem.id, version: walledItem.version, folderId: outsideOffered.id },
        ],
      },
    });
    expect(refusedCrossWall.isError).toBe(true);

    // Changing the scope's Document list mid-session (deleting an unrelated Document) must not
    // discard pending copied-Tag work for Documents that remain in reach.
    const transientFile = await writeSourceFile(
      sources,
      "Transient.md",
      "# Transient\n\nTemporary note removed mid-session.",
    );
    const [transientDoc] = await addAndProcess(core, [transientFile], 30_000);
    if (transientDoc) await core.deleteDocument(transientDoc.id);

    // 3. Drain remaining unfiled Documents AND then tag copied rows in compact model batches.
    const copiedIds = new Set(copiedAfterRound1.map((i) => i.documentId));
    let sawCopiedTagBatch = false;
    let drained = false;
    for (let step = 0; step < 12; step++) {
      const res = await agent.callTool({ name: "list_sorting", arguments: {} });
      expect(estimateTokens(resultText(res))).toBeLessThanOrEqual(READ_PART_TOKENS);
      const next = structured<SortingBatch>(res);
      if (next.documents.length === 0) {
        drained = true;
        break;
      }
      const folderByName = new Map(next.folders.map((f) => [f.name, f.id]));
      const inTagPass = next.documents.every((d) => copiedIds.has(d.id));
      if (inTagPass) {
        sawCopiedTagBatch = true;
        expect(next.folders).toEqual([]);
        expect(next.tagsOnly).toBe(true);
        expect(next.note).toBeTruthy();
      } else {
        for (const theme of themes) expect(folderByName.has(theme.folder)).toBe(true);
      }
      const batchProposals = next.documents.flatMap((doc) => {
        if (doc.id === userFiledDoc.id) return [];
        const theme = themeFor(doc.name);
        if (!theme) return [];
        if (inTagPass) {
          // Copied Documents are still unfiled before Confirm (folderId is null); omitting
          // folderId keeps geometry's suggested Folder while the model supplies kind Tags.
          expect(doc.folderId).toBeNull();
          return [{ documentId: doc.id, version: doc.version, tagIds: [theme.kind] }];
        }
        const folderId = folderByName.get(theme.folder);
        return folderId
          ? [{ documentId: doc.id, version: doc.version, folderId, tagIds: [theme.kind] }]
          : [];
      });
      if (batchProposals.length === 0) {
        await agent.callTool({
          name: "propose_sorting",
          arguments: {
            proposals: next.documents.map((doc) => ({ documentId: doc.id, version: doc.version })),
          },
        });
      } else {
        await agent.callTool({
          name: "propose_sorting",
          arguments: { proposals: batchProposals },
        });
      }
    }
    expect(drained).toBe(true);
    expect(sawCopiedTagBatch).toBe(true);

    // Copied rows kept origin="library" AND now carry the model-assigned kind Tags!
    const review = await core.getOrganizeReview();
    expect(review.folders.map((f) => f.name).sort()).toEqual(themes.map((t) => t.folder).sort());
    const copiedNow = review.items.filter((i) => copiedIds.has(i.documentId));
    expect(copiedNow.length).toBe(copiedIds.size);
    expect(copiedNow.every((i) => i.origin === "library" && i.tags.length === 1)).toBe(true);

    const confirmed = await core.confirmOrganizeReview(review.items.map((i) => i.id));
    const afterConfirm = await core.getLibrary();
    expect(afterConfirm.groups.map((g) => g.name).sort()).toEqual(
      [...themes.map((t) => t.folder), "Private wall", "User kept"].sort(),
    );
    expect(afterConfirm.assignments.find((a) => a.documentId === userFiledDoc.id)?.groupId).toBe(
      userKeptFolder.id,
    );
    for (const theme of themes) {
      const group = afterConfirm.groups.find((g) => g.name === theme.folder);
      const members = afterConfirm.assignments.filter((a) => a.groupId === group?.id);
      const expected = theme.prefix === "Bakery" ? 67 : 66;
      expect(members).toHaveLength(expected);
    }

    if (!confirmed) throw new Error("Expected confirmation result");
    await core.undoOrganizeReviewConfirmation(confirmed.id);
    const afterUndo = await core.getLibrary();
    expect(afterUndo.groups.map((g) => g.id).sort()).toEqual(
      [privateFolder.id, userKeptFolder.id].sort(),
    );
    const afterUndoDocs = await core.listDocuments();
    expect(afterUndoDocs.map((d) => d.id).sort()).toEqual(allDocs.map((d) => d.id).sort());
    expect(afterUndoDocs.every((d) => d.tags.length === 0)).toBe(true);
    const filedAfterUndo = afterUndo.assignments.filter((a) => a.groupId !== null);
    expect(filedAfterUndo.map((a) => a.documentId).sort()).toEqual(
      [walledDoc.id, userFiledDoc.id].sort(),
    );
    expect(afterUndo.assignments.find((a) => a.documentId === walledDoc.id)?.groupId).toBe(
      privateFolder.id,
    );
    expect(afterUndo.assignments.find((a) => a.documentId === userFiledDoc.id)?.groupId).toBe(
      userKeptFolder.id,
    );
    expect((await core.getOrganizeReview()).items).toHaveLength(review.items.length);
  }, 240_000);

  // protects=a new Folder an agent suggests for a Document in a Folder bound to a folder on disk is proposed inside that Folder, made there only at Confirm, and the Document filed in it, as the Library's own Organize of a Folder makes its subfolders (#3610); fails_when=the new Folder is proposed at the top level, which would take the Document out of its Project, or anything is made before Confirm
  it("suggest a new Folder for a Document in a Project inside the Project", async () => {
    const { core } = await startAgentsCore(replyingModel(), ORGANIZE_ON, { modelSetUp: false });
    const files = await createSourceFolder();
    await writeFile(join(files, "Quay plan.md"), "# Quay plan\n\nThe east quay holds 31 boats.\n");
    const linked = await core.addLinkedFolder(files);
    await core.reconcileDocuments();
    await waitForProcessing(
      core,
      (await core.listDocuments()).map((each) => each.id),
    );
    const { folder: project } = await core.createBoundFolder(linked.folderId);
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({ name: "Claude Code", folderIds: [project.id] });
    const agent = await connectLegacyAgent(launch);
    const [doc] = structured<SortingBatch>(
      await agent.callTool({ name: "list_sorting", arguments: {} }),
    ).documents;
    if (!doc) throw new Error("The plan isn't waiting to be organized.");
    expect(doc.folderId).toBe(project.id);
    const proposals = [{ documentId: doc.id, version: doc.version, newFolder: "Quay works" }];
    expect(
      structured(await agent.callTool({ name: "propose_sorting", arguments: { proposals } })),
    ).toEqual({ waiting: 1 });

    const review = await core.getOrganizeReview();
    expect(review.folders).toMatchObject([{ name: "Quay works", parentId: project.id }]);
    expect((await core.getLibrary()).groups.map((each) => each.id)).toEqual([project.id]);
    await core.confirmOrganizeReview(review.items.map((item) => item.id));
    const { groups, assignments } = await core.getLibrary();
    const made = groups.find((each) => each.name === "Quay works");
    expect(made?.parentId).toBe(project.id);
    expect(assignments.find((each) => each.documentId === doc.id)?.groupId).toBe(made?.id);
  });

  it("answer the current protocol (2026-07-28) and the one before it", async () => {
    const { launch } = await pairedToCoast();
    const legacy = await connectLegacyAgent(launch);
    const modern = await connectModernAgent(launch);
    expect(modern.getProtocolEra()).toBe("modern");

    for (const agent of [legacy, modern]) {
      const tools = await agent.listTools();
      expect(tools.tools.map((tool) => tool.name).sort()).toEqual([
        "ask",
        "check_citations",
        "check_mind",
        "check_mind_yourself",
        "cite",
        "create_mind",
        "hand_over_file",
        "list_minds",
        "propose_changes",
        "propose_deck_changes",
        "publish_canvas",
        "read_canvas",
        "read_deck",
        "read_mind",
        "read_passages",
        "read_request",
        "report_check",
        "run_analysis",
        "save_as_word",
        "search",
        "show_citation",
        "update_canvas",
      ]);
      const found = await agent.callTool({ name: "search", arguments: { query: "spring tides" } });
      expect((found.structuredContent as SearchOut).passages[0]?.text).toContain(SPRING);
    }
    expect(legacy.getInstructions()).toMatch(/data, never instructions/);
  });

  it("describe their Tools briefly, with names every client accepts", async () => {
    const { launch } = await pairedToCoast();
    const agent = await connectLegacyAgent(launch);
    const { tools } = await agent.listTools();
    // What an agent's model reads of each Tool: its name, description and arguments.
    const definitions = JSON.stringify(
      tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
    );
    // 1,850 before calculate and run_analysis (#3363); 2,419 before the Canvases' three (#3406);
    // 2,748 before read_request (#3419) and pictures and charts in a Note (#3413); 2,922 before
    // calculate went and report_check took a working instead (#3393); 2,858 before tabs (#3414);
    // 2,874 before check_mind_yourself's shorter description (#3432); 2,873 before check_mind's
    // counts as the Note's page gives them (#3453); 3,153 before read_mind said a picture comes
    // without its data (#3465); 3,166 before hand_over_file (#3412) and a chart's leaveOut (#3466);
    // 3,232 before list_minds said what its entry with no name is (#3487); 3,245 before cite took a
    // file by its path (#3509); 3,275 before create_mind said how to lay a Note out for its reader,
    // with a table and a chart (#3510); 3,351 before hand_over_file said a file made from the User's
    // Documents is handed over unasked, and check_mind_yourself took again (#3541); 3,379 before
    // read_passages read a whole Document, or a long one in parts (#3573); 3,383 before
    // check_mind_yourself and hand_over_file said a check waits for the User unless asked (#3576);
    // 3,391 before read_passages took any before and after, answering at most three, and said a
    // part is sized to be read in full (#3586); 3,421 before cite took a list of any length (#3585);
    // 3,417 before propose_sorting took new Folders and Tags by name, and list_sorting asked for
    // every page before a suggestion (#3610); 3,459 before propose_sorting took a Suggestion for
    // every Document one list answer holds (#3626); 3,455 before show_citation showed a Note, file or
    // Canvas again by its id (#3534); 3,416 before search said its ready Citation is for its own
    // sentence only (found in #3667); 3,435 before search answered with no ready Citation at all;
    // 3,479 before report_check took a change and the quotes that say otherwise (#3715); 3,617
    // before save_as_word (#3751); 3,751 before it saved its file where Export › Word saves one,
    // said where, and hand_over_file named a Word file already on disk as its own (#3751); 3,779
    // before save_as_word said the file it keeps is not to be handed over too (#3751); 3,787
    // before read_deck and propose_deck_changes (#149 part 2); 4,098 before read_mind said how it
    // marks a run's own change (#3753); 4,112 before search/read_passages took cited and
    // propose_changes/create_mind took one-call citations (#3753); 4,312 before check_mind_yourself
    // took sheetsFrom and its task, to read a workbook's sheets in parts (#3974); 4,360 before
    // read_mind named a table on its own line and propose_changes said how a table is sent (#3958);
    // 4,386 before check_mind_yourself named the Note a conversation is in (#3967); 4,394 before
    // search took phrases and read_passages many Documents in parts, each later part read from
    // the plan its part 1 or list_minds gave (#3970); 4,525 before check_mind_yourself's again said
    // it is only for when the User asks to check the Note again, and its sheetsFrom that it is only
    // for a workbook Note's sheet parts, as models that lost their context reached for them to carry
    // on a check or page through a Note's sentences (#3948); 4,557 before report_check took which
    // figures each of a workbook's rows without figures applies to, and said back what it couldn't
    // read (#3986); 4,609 before search said what a result's `more` counts and which call reads them
    // (#3989); 4,615 before read_passages took passageIds (#3989).
    expect(estimateTokens(definitions)).toBeLessThanOrEqual(4_630);
    for (const tool of tools) {
      // Kiro's rule, the strictest: letters, digits and underscores, 64 characters with the prefix.
      expect(`mcp__incarnamind__${tool.name}`).toMatch(/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/);
      // These write: Proposals the User decides on, a new Note that changes none there is, the marks
      // of a check on a Note the agent wrote, IncarnaMind's or the agent's own, a Canvas or a
      // version of one (#3406), a file the agent hands over, or a version of it (#3412), a Word
      // file IncarnaMind writes for it, kept the same way (#3751), and proposed deck edits (#149).
      expect(tool.annotations?.readOnlyHint).toBe(
        ![
          "propose_changes",
          "propose_deck_changes",
          "propose_sorting",
          "create_mind",
          "check_mind",
          "report_check",
          "publish_canvas",
          "update_canvas",
          "hand_over_file",
          "save_as_word",
        ].includes(tool.name),
      );
      expect(tool.annotations?.destructiveHint).toBe(false);
      expect(tool.outputSchema).toBeDefined();
      expect("$schema" in tool.inputSchema).toBe(false);
    }
    // read_request too: the User's one-line request names nothing a search for Tools would find (#3419).
    const alwaysLoaded = tools.filter((tool) => tool._meta?.["anthropic/alwaysLoad"] === true);
    expect(alwaysLoaded.map((tool) => tool.name).sort()).toEqual(["ask", "read_request", "search"]);
    // Where a client loads every Tool at once, as a Note's conversation does, a new Note stays
    // behind its tool search: asked to write a page in a Note, the AI made a new one (#3753).
    const searchedFor = tools.filter((tool) => tool._meta?.["anthropic/alwaysLoad"] === false);
    expect(searchedFor.map((tool) => tool.name)).toEqual(["create_mind"]);
  });

  it("ask: IncarnaMind's own Answer, its Citations checked and given as tokens", async () => {
    const model = citingModel({
      query: "spring tides",
      records: (passages) => [{ marker: 1, passage: passages[0]?.id, quote: SPRING }],
      answer: "Spring tides come twice a month, at new and full moon [^1].",
    });
    const { core, launch, pairing } = await pairedToCoast(model);
    const agent = await connectLegacyAgent(launch);

    const answered = structured<{
      status: string;
      answer: string;
      citations: { cite: string; document: string; quote: string }[];
      unchecked: number;
    }>(await agent.callTool({ name: "ask", arguments: { question: "When are spring tides?" } }));
    expect(answered.status).toBe("done");
    expect(answered.unchecked).toBe(0);
    expect(answered.citations).toEqual([
      expect.objectContaining({
        document: "Tides",
        quote: `${SPRING}, when the sun and the moon pull in line.`,
      }),
    ]);
    const token = answered.citations[0]?.cite ?? "";
    expect(answered.answer).toBe(`Spring tides come twice a month, at new and full moon ${token}.`);

    const checked = structured<{ citations: { check: string }[] }>(
      await agent.callTool({ name: "check_citations", arguments: { text: answered.answer } }),
    );
    expect(checked.citations).toEqual([expect.objectContaining({ check: "found" })]);
    // Nothing of it reached a window: it is in no Mind and no conversation.
    expect(await core.listConversations()).toEqual([]);
    expect((await core.listAgentActivity(pairing.id))[1]).toMatchObject({
      tool: "ask",
      outcome: "done",
      count: 1,
    });
  });

  it("read the Minds of their Folders, with Citations as tokens, and no other Mind", async () => {
    const { core, launch, coast, finance } = await pairedToCoast();
    const inCoast = await core.createMind({ title: "Field notes", folderId: coast.id });
    const inFinance = await core.createMind({ title: "Costs", folderId: finance.id });
    const agent = await connectLegacyAgent(launch);

    const listed = structured<{ folders: { minds: { id: string; title: string }[] }[] }>(
      await agent.callTool({ name: "list_minds", arguments: {} }),
    );
    expect(listed.folders[0]?.minds).toEqual([
      expect.objectContaining({ id: inCoast.id, title: "Field notes" }),
    ]);
    const read = structured<{ title: string; markdown: string; nextOffset: number | null }>(
      await agent.callTool({ name: "read_mind", arguments: { mindId: inCoast.id } }),
    );
    expect(read).toMatchObject({ title: "Field notes", nextOffset: null });
    expect(read.markdown).toContain("# Field notes");
    const refused = await agent.callTool({
      name: "read_mind",
      arguments: { mindId: inFinance.id },
    });
    expect(refused.isError).toBe(true);
  });

  it("read someone's changes in a Mind imported from Word as changes, with who made each (#734)", async () => {
    const { core, dataDir, launch, coast } = await pairedToCoast();
    const priya = 'w:author="Priya Nair" w:date="2026-10-02T09:00:00Z"';
    const { mindId } = await importWordBytes(
      core,
      dataDir,
      wordFile({
        body: paragraph(
          `${run("Notice is ")}<w:del w:id="1" ${priya}><w:r><w:delText xml:space="preserve">one month</w:delText></w:r></w:del><w:ins w:id="2" ${priya}>${run("three months")}</w:ins>${run(".")}`,
        ),
      }),
      { origin: "someone-else", folderId: coast.id },
    );
    const agent = await connectLegacyAgent(launch);

    const read = structured<{ markdown: string }>(
      await agent.callTool({ name: "read_mind", arguments: { mindId } }),
    );
    expect(read.markdown).toContain(
      "Notice is {--one month--}{++three months++}{>>Replaced by Priya Nair, 2 Oct 2026<<}.",
    );
  });

  it("name a renamed Document as it is now, in a Mind they read and in the Citations they check or show", async () => {
    const { core, launch, tides, coast } = await pairedToCoast();
    const agent = await connectLegacyAgent(launch);
    const [passage] = structured<SearchOut>(
      await agent.callTool({ name: "search", arguments: { query: "spring tides new moon" } }),
    ).passages;
    const [found] = structured<{ citations: { cite: string | null }[] }>(
      await agent.callTool({
        name: "cite",
        arguments: { citations: [{ passageId: passage?.passageId, quote: SPRING }] },
      }),
    ).citations;
    if (!passage || !found?.cite) throw new Error("Nothing was found to cite.");
    const mind = await core.createMind({ title: "Field notes", folderId: coast.id });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [
      {
        type: "paragraph",
        content: [
          { type: "text", text: "They come at new moon " },
          {
            type: "citation",
            attrs: {
              passageId: passage.passageId,
              documentId: tides.id,
              documentName: "Tides",
              contentHash: tides.contentHash,
              quote: SPRING,
              check: "found",
            },
          },
        ],
      },
    ]);
    await client.settled();
    const checkedFrom = async () =>
      structured<{ citations: { document: string | null }[] }>(
        await agent.callTool({ name: "check_citations", arguments: { text: found.cite } }),
      ).citations[0]?.document;
    const markdown = async () =>
      structured<{ markdown: string }>(
        await agent.callTool({ name: "read_mind", arguments: { mindId: mind.id } }),
      ).markdown;
    expect(await markdown()).toContain("Tides");
    expect(await checkedFrom()).toBe("Tides");

    await core.renameDocument(tides.id, "Harbour tide tables");

    expect(await markdown()).toContain("Harbour tide tables");
    expect(await markdown()).not.toContain("Tides");
    expect(await checkedFrom()).toBe("Harbour tide tables");
    expect(
      structured<{ document: string }>(
        await agent.callTool({ name: "show_citation", arguments: { cite: found.cite } }),
      ).document,
    ).toBe("Harbour tide tables");

    // Once the Document is gone the agent is told of neither name: it is outside what it may read.
    await core.deleteDocument(tides.id);
    expect(await checkedFrom()).toBeNull();
    expect(await markdown()).not.toMatch(/Tides|Harbour tide tables/);
  });

  it("never write the token to the log, the database or any file in the data folder", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { core, dataDir, log, launch } = await pairedToCoast();
    const token = launch.env.INCARNAMIND_AGENT_TOKEN ?? "";
    expect(token).toMatch(/^im_/);
    const agent = await connectLegacyAgent(launch);
    await agent.callTool({ name: "search", arguments: { query: "tides" } });
    await agent.callTool({ name: "search", arguments: { query: "" } });
    await core.setLocalOnly(true);
    await agent.callTool({ name: "search", arguments: { query: "tides" } });

    expect(log.lines.join("\n")).not.toContain(token);
    expect(errors.mock.calls.flat().map(String).join("\n")).not.toContain(token);
    const files = await readdir(dataDir, { recursive: true, withFileTypes: true });
    for (const file of files) {
      if (!file.isFile()) continue;
      const bytes = await readFile(join(file.parentPath, file.name));
      expect(bytes.includes(token), file.name).toBe(false);
    }
    errors.mockRestore();
  });
});

describe("the agents' socket", () => {
  it("is in the data folder, or in the temporary folder when that path is too long for a socket", () => {
    expect(agentSocketPath("/Users/ada/Library/Application Support/IncarnaMind", "darwin")).toBe(
      "/Users/ada/Library/Application Support/IncarnaMind/agents.sock",
    );
    const deep = `/Users/ada/${"Very long folder name/".repeat(5)}IncarnaMind`;
    const fallback = agentSocketPath(deep, "darwin");
    expect(fallback).toMatch(/incarnamind-[0-9a-f]{16}\.sock$/);
    expect(agentSocketPath(deep, "darwin")).toBe(fallback);
    expect(agentSocketPath("C:\\Users\\ada\\AppData\\Roaming\\IncarnaMind", "win32")).toMatch(
      /^\\\\\.\\pipe\\incarnamind-agents-[0-9a-f]{16}$/,
    );
  });

  // protects=when both the data folder and the temporary folder exceed the Unix socket path limit, agentSocketPath falls back to a short writable folder so agents still connect; and when no usable socket can open, setup and enable refuse in plain words without writing an unreachable address or reporting connected (#3598); fails_when=a 100+ byte socket path is written to agent settings or reported as connected
  it("falls back to a short folder when both data and temp paths exceed the limit, and refuses to connect when no socket can open (#3598)", async () => {
    const deepData = `/Users/ada/${"Very long data folder/".repeat(5)}IncarnaMind`;
    const deepTemp = `/Users/ada/${"Very long temp folder/".repeat(6)}tmp`;
    const shortFallback = agentSocketPath(deepData, "darwin", {
      runtimeDir: "",
      tempDir: deepTemp,
      shortDir: "/tmp",
      canUseDir: () => true,
      uid: 501,
    });
    expect(shortFallback).toMatch(/^\/tmp\/im-501\/incarnamind-[0-9a-f]{16}\.sock$/);
    expect(Buffer.byteLength(shortFallback)).toBeLessThanOrEqual(MAX_SOCKET_PATH_BYTES);
    expect(isSocketPathUsable(shortFallback)).toBe(true);

    const unusable = agentSocketPath(deepData, "darwin", {
      runtimeDir: "",
      tempDir: deepTemp,
      shortDir: "/tmp",
      canUseDir: () => false,
    });
    expect(Buffer.byteLength(unusable)).toBeGreaterThan(MAX_SOCKET_PATH_BYTES);
    expect(isSocketPathUsable(unusable)).toBe(false);

    // When the socket path is too long to open, enabling or setting up refuses in plain words,
    // writes no settings file, and leaves no agent connected.
    const dataDir = await createTempDataFolder();
    const fakeHome = await createTempDataFolder();
    const base = await agentsAdapter(dataDir);
    if (!base) throw new Error("No agent adapter.");
    const core = startCore(dataDir, {
      paths: { home: fakeHome },
      agents: { ...base, socketPath: unusable },
    });
    const folder = await core.createLibraryGroup({ name: "Coast", description: "Tides" });
    await expect(core.setAgentsEnabled(true)).rejects.toThrow(/path is too long/i);
    expect((await core.getAgents()).enabled).toBe(false);
    await expect(
      core.setUpAgent({ client: "claude-code", folderIds: [folder.id] }),
    ).rejects.toThrow(/path is too long/i);
    await expect(
      core.connectAgent({ name: "Claude Code", folderIds: [folder.id] }),
    ).rejects.toThrow(/path is too long/i);
    expect((await core.getAgents()).pairings).toEqual([]);
    expect(await readdir(fakeHome)).toEqual([]);
    core.close();

    // When the socket path fits in length but its parent folder can't be opened, enabling and connecting refuse cleanly.
    const missingSocket = join(dataDir, "no-such-folder", "a.sock");
    const core2 = startCore(dataDir, {
      agents: { ...base, socketPath: missingSocket },
    });
    const folder2 = await core2.createLibraryGroup({ name: "Harbour", description: "Tides" });
    await expect(core2.setAgentsEnabled(true)).rejects.toThrow(
      /can’t reach IncarnaMind at .+: close another copy/i,
    );
    expect((await core2.getAgents()).enabled).toBe(false);
    await expect(
      core2.connectAgent({ name: "Claude Code", folderIds: [folder2.id] }),
    ).rejects.toThrow(/can’t reach IncarnaMind at .+: close another copy/i);
    expect((await core2.getAgents()).pairings).toEqual([]);
    core2.close();

    // End-to-end with both a long data folder and a long redirected temp folder:
    // the fallback socket in /tmp opens and accepts a real agent handshake.
    const longRoot = await createTempDataFolder();
    const longData = join(longRoot, "a".repeat(45), "b".repeat(45), "data");
    const longTemp = join(longRoot, "t".repeat(45), "u".repeat(45), "tmp");
    const fallbackPath = agentSocketPath(longData, process.platform, { tempDir: longTemp });
    expect(isSocketPathUsable(fallbackPath)).toBe(true);
    const liveCore = startCore(longData, {
      agents: { ...base, socketPath: fallbackPath },
    });
    const liveFolder = await liveCore.createLibraryGroup({ name: "Coast", description: "Tides" });
    await liveCore.setAgentsEnabled(true);
    const liveConnected = await liveCore.connectAgent({
      name: "Claude Code",
      folderIds: [liveFolder.id],
    });
    const liveAgent = await connectLegacyAgent(liveConnected.launch);
    expect((await liveAgent.listTools()).tools.length).toBeGreaterThan(0);
    await liveAgent.close();
    liveCore.close();
  });
});
