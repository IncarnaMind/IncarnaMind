/**
 * Reading a Document named by its own id in a part read (#4132): a standing desktop chat app's
 * `read_passages` part read gives a named Document while it is in reach (even moved to another
 * shared Folder) and refuses it once it is out of reach or behind a wall.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";

interface PartOut {
  part: number;
  parts: number;
  plan: string;
  documents: { documentId: string; document: string; text?: string; next?: string }[];
}

const SENTENCE =
  "Berth readings, tide gauges and vessel movements recorded for the seasonal audit. ";

const outOf = (result: unknown) => {
  const { isError, structuredContent, content } = result as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: { text?: string }[];
  };
  return {
    refused: isError ? (content?.[0]?.text ?? "") : null,
    out: structuredContent as PartOut,
  };
};

describe("a Document named by its id in a part read (#4132)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=a Document named by its own id in a part read is given while it is in reach, also after it moved to another shared Folder, and refused once it is out of reach or behind a wall; fails_when=a Document out of reach or walled is read through the plan that once counted it, or one moved to another shared Folder is refused
  it("reads a Document named by its id while it is in reach, and refuses it once it isn't", async () => {
    const { core } = await startAgentsCore(checkingModel({}, []), {}, { modelSetUp: false });
    const sources = await createSourceFolder();
    const folder = (name: string, parentId: string | null = null, keepInside = false) =>
      core.createLibraryGroup({ name, description: "", parentId, keepInside });
    const harbour = (await folder("Harbour")).id;
    const docks = (await folder("Docks")).id;
    const elsewhere = (await folder("Elsewhere")).id;
    const legal = (await folder("Legal", harbour, true)).id;
    const small = (name: string) => ({
      name: `${name}.md`,
      body: `# ${name}\n\nMARKER-${name}: ${SENTENCE}`,
    });
    const docs = await addAndProcess(
      core,
      await Promise.all(
        [small("Charlie log"), small("Delta log")].map((each) =>
          writeSourceFile(sources, each.name, each.body),
        ),
      ),
    );
    for (const doc of docs) await core.assignDocumentGroup(doc.id, harbour);
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Desktop App",
      client: "claude-desktop",
      folderIds: [harbour, docks],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    const outcomes: Record<string, { refused: boolean; given: string[] }> = {};
    try {
      const read = async (args: Record<string, unknown>) =>
        outOf(await agent.callTool({ name: "read_passages", arguments: { cited: true, ...args } }));
      const delta = docs[1]?.id ?? "";
      const { plan } = (await read({ folderId: harbour, part: 1 })).out;
      for (const [where, target] of [
        ["docks", docks],
        ["elsewhere", elsewhere],
        ["legal", legal],
      ] as const) {
        await core.assignDocumentGroup(delta, target);
        const { refused, out } = await read({ plan, part: 1, documentId: delta });
        outcomes[where] = {
          refused: refused !== null,
          given: refused === null ? out.documents.map((doc) => doc.document) : [],
        };
      }
    } finally {
      await agent.close();
    }
    expect(outcomes).toEqual({
      docks: { refused: false, given: ["Delta log"] },
      elsewhere: { refused: true, given: [] },
      legal: { refused: true, given: [] },
    });
  });
});
