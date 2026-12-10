/**
 * The Passages `check_mind_yourself` gives a sentence when a Folder is no longer shared with the
 * agent while the Check's search runs (#4322): what the agent no longer reaches is left out before
 * the three Passages are picked, so the place it held goes to a Document the agent still reaches.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { OwnAiRunner, OwnAiStatus } from "../../src/core/adapters";
import { CHECK_PASSAGE_SEARCH_PARAMETERS } from "../../src/core/agents/diversePassages";
import type { WindowedPassage } from "../../src/core/documents/search";
import { setMindScope } from "../../src/shared/mindScope";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, writeMind } from "../helpers/minds";

const afterCheckSearch: { run?: () => Promise<void> } = {};

vi.mock("../../src/core/documents/searchTool", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/core/documents/searchTool")>();
  return {
    ...actual,
    searchDocumentsTool: async (
      ...args: Parameters<typeof actual.searchDocumentsTool>
    ): Promise<WindowedPassage[]> => {
      const found = await actual.searchDocumentsTool(...args);
      const parameters = args[2]?.parameters;
      const run = afterCheckSearch.run;
      if (
        run &&
        parameters?.candidates === CHECK_PASSAGE_SEARCH_PARAMETERS.candidates &&
        parameters?.maxDocuments === CHECK_PASSAGE_SEARCH_PARAMETERS.maxDocuments
      ) {
        afterCheckSearch.run = undefined;
        await run();
      }
      return found;
    },
  };
});

const WORDS = (
  "amber bristle cobble drizzle ember fathom gravel hollow ivory jostle kettle ledger marble nimbus " +
  "orchid pewter quartz ribbon saddle thimble umber velvet wicker yonder zephyr anchor bramble copper"
).split(" ");

function filler(seed: number): string {
  let state = seed * 7919 + 13;
  const words: string[] = [];
  for (let i = 0; i < 190; i += 1) {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    words.push(WORDS[state % WORDS.length] ?? "amber");
  }
  return `${words.join(" ")}.`;
}

const CLAIM = "The beacon lantern burns at 40 lumens at the harbour.";

function beaconDocument(name: string, seed: number, strong: boolean): string {
  const hit = `The beacon lantern of ${name} burns at 40 lumens at the harbour.`;
  return [
    `# ${name}`,
    ...[0, 1, 2].map((k) => filler(seed * 10 + k)),
    strong ? `${CLAIM} ${CLAIM} ${hit} ${CLAIM}` : hit,
    ...[4, 5, 6].map((k) => filler(seed * 10 + k)),
  ].join("\n\n");
}

interface CheckTaskPayload {
  sentences: { n: number; passages?: string[] }[];
  passages: { ref: string; document: string }[];
}

describe("check_mind_yourself when a Folder stops being shared during its search (#4322)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  });

  // protects=Passages of a Document the agent stopped reaching during the search are left out before the three are picked, so the sentence still gets three Passages from the Documents it reaches; fails_when=the reach filter runs after the picker (the walled Document takes places that are then emptied) or a walled Passage is given
  it("gives three Passages from the Documents still shared when the best one is walled during the search", async () => {
    let mindId = "";
    let task: CheckTaskPayload | null = null;
    const ownAi: OwnAiRunner = {
      installed: async () => true,
      purge: async () => true,
      choosesModes: () => true,
      status: async (): Promise<OwnAiStatus> => ({ kind: "ready" }),
      run: async (request) => {
        request.started?.();
        const agent = await connectLegacyAgent(request.server);
        try {
          const result = (await agent.callTool({
            name: "check_mind_yourself",
            arguments: { mindId },
          })) as { isError?: boolean; structuredContent?: unknown };
          expect(result.isError ?? false).toBe(false);
          task = result.structuredContent as CheckTaskPayload;
          return { kind: "finished", reply: "Done." };
        } finally {
          await agent.close();
        }
      },
    };
    const { core } = await startAgentsCore(checkingModel({}, []), { ownAi }, { modelSetUp: false });
    const sources = await createSourceFolder();
    const home = await core.createLibraryGroup({ name: "Home", description: "" });
    const walled = await core.createLibraryGroup({ name: "Walled", description: "" });
    const [f1, f2, g1] = await addAndProcess(core, [
      await writeSourceFile(sources, "F1.md", beaconDocument("F1", 0, false)),
      await writeSourceFile(sources, "F2.md", beaconDocument("F2", 1, false)),
      await writeSourceFile(sources, "G1.md", beaconDocument("G1", 3, true)),
    ]);
    if (!f1 || !f2 || !g1) throw new Error("Documents were not added");
    await core.assignDocumentGroup(f1.id, home.id);
    await core.assignDocumentGroup(f2.id, home.id);
    await core.assignDocumentGroup(g1.id, walled.id);
    await core.setAgentsEnabled(true);
    const { pairing } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [home.id, walled.id],
      propose: false,
    });

    const mind = await core.createMind({ title: "Beacon", folderId: home.id });
    mindId = mind.id;
    const client = await connectToMind(core, mind.id);
    writeMind(client, [note(CLAIM)]);
    setMindScope(client.doc, { folderIds: [home.id, walled.id], tagIds: [], documentIds: [] });
    await client.settled();

    let searchFound = false;
    afterCheckSearch.run = async () => {
      searchFound = true;
      await core.updateAgent(pairing.id, { folderIds: [home.id] });
    };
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

    expect(searchFound).toBe(true);
    const given = task as CheckTaskPayload | null;
    const byRef = new Map((given?.passages ?? []).map((p) => [p.ref, p.document]));
    const documents = (given?.sentences[0]?.passages ?? []).map((ref) => byRef.get(ref));
    expect(documents).toHaveLength(3);
    expect(documents).not.toContain("G1");
    expect(new Set(documents)).toEqual(new Set(["F1", "F2"]));
  }, 60_000);
});
