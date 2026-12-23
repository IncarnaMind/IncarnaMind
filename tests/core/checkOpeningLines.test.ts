import { beforeAll, describe, expect, it } from "vitest";
import type { OwnAiRunner } from "../../src/core/adapters";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { heading, note, writeMind } from "../helpers/minds";

interface Task {
  task: string;
  sentences: { n: number; text: string; passages?: string[] }[];
  passages?: { ref: string; document: string; text: string }[];
}

const talk = (about: string) =>
  Array.from(
    { length: 40 },
    (_, at) => `${about}, said once more as point ${at + 1} of the morning.`,
  ).join(" ");

/** The Passages a Check gives `sentence`, in a Note that opens with `opening`. */
async function givenFor(
  documents: Record<string, string>,
  opening: string[],
  sentence: string,
): Promise<{ document: string; text: string }[]> {
  let mindId = "";
  const passages = new Map<string, { document: string; text: string }>();
  let refs: string[] = [];
  const ownAi: OwnAiRunner = {
    installed: async () => true,
    purge: async () => true,
    choosesModes: () => true,
    status: async () => ({ kind: "ready" }),
    run: async (request) => {
      request.started?.();
      const agent = await connectLegacyAgent(request.server);
      try {
        const call = async (name: string, args: Record<string, unknown>) =>
          (await agent.callTool({ name, arguments: args })).structuredContent as Partial<Task>;
        while (refs.length === 0) {
          const page = await call("check_mind_yourself", { mindId });
          if (!page.sentences?.length) break;
          for (const { ref, document, text } of page.passages ?? []) {
            passages.set(ref, { document, text });
          }
          refs = page.sentences.find(({ text }) => text === sentence)?.passages ?? [];
          await call("report_check", {
            mindId,
            task: page.task,
            results: page.sentences.map(({ n }) => ({ n, verdict: "nothing to check" })),
          });
        }
        return { kind: "finished", reply: "Done." };
      } finally {
        await agent.close();
      }
    },
  };
  const { core } = await startAgentsCore(checkingModel({}, []), { ownAi }, { modelSetUp: false });
  const folder = await core.createLibraryGroup({ name: "Halden", description: "" });
  const sources = await createSourceFolder();
  const files = await Promise.all(
    Object.entries(documents).map(([name, text]) => writeSourceFile(sources, name, text)),
  );
  for (const added of await addAndProcess(core, files)) {
    await core.assignDocumentGroup(added.id, folder.id);
  }
  await core.setAgentsEnabled(true);
  await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [folder.id],
    propose: false,
  });
  mindId = (await core.createMind({ title: "Call", folderId: folder.id })).id;
  const client = await connectToMind(core, mindId);
  writeMind(client, [...opening.map((line) => note(line)), heading(2, "Actions"), note(sentence)]);
  await client.settled();
  const ended = new Promise<void>((resolve) => {
    core.on("agents.ownCheck", () => resolve());
  });
  expect(await core.checkWithOwnAi(mindId)).toMatchObject({ kind: "started" });
  await ended;
  return refs.flatMap((ref) => passages.get(ref) ?? []);
}

describe("the Passages a Check gives a sentence under a Note's opening lines", () => {
  beforeAll(buildAgentShim, 60_000);

  it("holds what the sentence says, whatever the User typed above the notes", async () => {
    const given = await givenFor(
      {
        "Call.md": [
          "# Call",
          talk("Training was too short last time and the drivers lost their tablets"),
          talk("Jonas knows about lost tablets and twelve depots start first"),
          talk("The morning queue at the gate takes too long"),
          "I'll send the list of managers by Wednesday.",
          talk("The hardware needs its own line in the cost sheet"),
          talk("Lost tablets were a problem in the training last time"),
        ].join("\n\n"),
      },
      [
        "Twelve depots start first, not thirty.",
        "Training was too short last time!",
        "Ask Jonas about lost tablets.",
      ],
      "The list of managers comes by Wednesday.",
    );
    expect(given.map(({ text }) => text).join("\n")).toContain("list of managers by Wednesday");
  }, 60_000);

  it("holds the Document an opening line names, where the sentence fits several alike", async () => {
    const contract = (client: string, days: number) =>
      `# ${client}\n\n${client} pays invoices within ${days} days.\n\n${talk(`The ${client} contract covers the depots`)}`;
    const given = await givenFor(
      {
        "Aldermoor.md": contract("Aldermoor", 30),
        "Birkfield.md": contract("Birkfield", 45),
        "Castlewick.md": contract("Castlewick", 60),
        "Dunmere.md": contract("Dunmere", 90),
      },
      ["This page is about Dunmere."],
      "Invoices are paid within 90 days.",
    );
    expect(given.map(({ document }) => document)).toContain("Dunmere");
  }, 60_000);
});
