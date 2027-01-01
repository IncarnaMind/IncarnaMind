import { beforeAll, describe, expect, it } from "vitest";
import { ALL_SHARED_ID } from "../../src/core/api";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { structured } from "../helpers/checkInConversation";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { appResult, checkFile } from "../helpers/fileChecks";
import { WorkbookBuilder } from "../helpers/financeWorkbooks";
import { markedDeck, NOTED, TWICE } from "../helpers/markedOffice";
import { readMind } from "../helpers/minds";

const berths = () => {
  const book = new WorkbookBuilder();
  book
    .sheet("Berths")
    .text("A1", "Berth")
    .text("B1", "Boats")
    .text("A2", "North")
    .number("B2", 42)
    .text("A3", "South")
    .number("B3", 19);
  return book.xlsx();
};

describe("The place a fix is asked for in the User's own file (#4972)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=#4972: asked to correct what the check of a workbook or a deck found, the User's AI is told the cell and its sheet, or the slide, of each sentence; fails_when=a request gives the words alone, or another cell or slide than the claim's
  it("names each sentence's cell and sheet, or its slide", async () => {
    const plans = Object.fromEntries(
      ["North — Boats: 42", "South — Boats: 19", TWICE, NOTED].map((words) => [
        words,
        { verdict: "unsupported" } as const,
      ]),
    );
    const { core } = await startAgentsCore(checkingModel(plans), {
      agents: {
        openLink: async () => undefined,
      },
    });
    const folder = await createSourceFolder();
    const added = await addAndProcess(core, [
      await writeSourceFile(folder, "Berths.xlsx", berths()),
      await writeSourceFile(folder, "Harbour plan.pptx", markedDeck()),
    ]);
    const bay = await core.createLibraryGroup({ name: "Kestrel Bay", description: "" });
    for (const file of added) await core.assignDocumentGroup(file.id, bay.id);
    await core.setAgentsEnabled(true);
    const { pairing, launch } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [bay.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);

    const requestFor = async (name: string, words: readonly string[]) => {
      const file = added.find((each) => each.name.startsWith(name));
      if (!file) throw new Error(`${name} was not added.`);
      const { start, client } = await checkFile(core, file.id);
      if (!client) throw new Error(`${name} was not checked: ${JSON.stringify(appResult(start))}`);
      await client.settled();
      const marks = new Map<string, string>();
      for (const node of readMind(client).toJSON().content ?? []) {
        const walk = (each: typeof node) => {
          for (const mark of each.marks ?? []) {
            if (mark.attrs?.id && each.text && !marks.has(each.text))
              marks.set(each.text, String(mark.attrs.id));
          }
          for (const child of each.content ?? []) walk(child);
        };
        walk(node);
      }
      const idOf = (sentence: string) => {
        const id = marks.get(sentence);
        if (!id) throw new Error(`${sentence} has no result: ${[...marks.keys()].join(", ")}`);
        return id;
      };
      await core.askAgent({
        pairingId: pairing.id,
        mindId: client.targetId,
        ask: {
          kind: "fix",
          sentences: words.map((sentence) => ({
            sentence,
            verdict: "unsupported",
            checkId: idOf(sentence),
          })),
        },
      });
      return structured<{ request: string }>(
        await agent.callTool({ name: "read_request", arguments: {} }),
      ).request;
    };

    const cells = await requestFor("Berths", ["42", "19"]);
    expect(cells).toContain("1. On cell B2 of the sheet “Berths”: ");
    expect(cells).toContain("2. On cell B3 of the sheet “Berths”: ");
    expect(await requestFor("Harbour plan", [TWICE])).toContain(`On slide 2: “${TWICE}”`);
    expect(await requestFor("Harbour plan", [NOTED])).toContain(`On slide 4: “${NOTED}”`);
  }, 90_000);

  it("opens search and citation updates from a file's sentence card", async () => {
    const { core } = await startAgentsCore(
      checkingModel({ "North — Boats: 42": { verdict: "unsupported" } }),
    );
    const folder = await createSourceFolder();
    const [file] = await addAndProcess(core, [
      await writeSourceFile(folder, "Berths.xlsx", berths()),
    ]);
    if (!file) throw new Error("Expected the file");
    await core.setAgentsEnabled(true);
    const { pairing } = await core.connectAgent({
      name: "Test program",
      client: "claude-code",
      folderIds: [ALL_SHARED_ID],
      propose: true,
    });
    const { start, client } = await checkFile(core, file.id);
    if (!client) throw new Error(`File not checked: ${JSON.stringify(appResult(start))}`);
    await client.settled();
    for (const mindId of [null, client.targetId]) {
      for (const kind of ["web-search", "update-citation"] as const) {
        const sentence = "42";
        const composed =
          kind === "web-search"
            ? { kind, sentence, language: "en" as const }
            : {
                kind,
                sentence,
                documentId: file.id,
                documentName: file.name,
                newQuote: null,
                language: "en" as const,
              };
        const result = await core.askAgent({
          pairingId: pairing.id,
          mindId,
          onScreen: [file.id],
          openChat: true,
          ask: { kind: "question", text: sentence, composed },
        });
        expect(result.kind).toBe("copy");
        if (result.kind === "copy") expect(result.text).toContain(sentence);
      }
    }
  }, 90_000);
});
