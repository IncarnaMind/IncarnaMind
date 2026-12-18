/**
 * A sentence a connected program checked itself and reported Contradicted, with the quote it found:
 * the card's fix takes that quote to the User's AI, which reads the Document the quote is from.
 */
import { describe, expect, it } from "vitest";
import { markedSentences } from "../../src/core/answers/checks/sentences";
import type { AskedSentence } from "../../src/core/api";
import { agentsAdapter, connectLegacyAgent } from "../helpers/agents";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";

const QUOTE = "Fuel cost £310,000 over the year, up from £284,000 in 2024.";
const CROSSINGS = "Tallow Sound Ferries ran 2,816 crossings.";
const FUEL = "Fuel cost doubled over the year.";

type Agent = Awaited<ReturnType<typeof connectLegacyAgent>>;
const structured = <T>(result: unknown): T => {
  const { isError, structuredContent } = result as { isError?: boolean; structuredContent?: T };
  if (isError || structuredContent === undefined) throw new Error(JSON.stringify(result));
  return structuredContent;
};

/** A Note whose second sentence a connected program checked itself and reported Contradicted. */
async function reportedContradiction() {
  const dataDir = await createTempDataFolder();
  const core = startCore(dataDir, { agents: await agentsAdapter(dataDir) });
  const sources = await createSourceFolder();
  const file = await writeSourceFile(
    sources,
    "Annual summary.md",
    `# Annual summary\n\n${CROSSINGS} ${QUOTE}`,
  );
  const [summary] = await addAndProcess(core, [file]);
  if (!summary) throw new Error("Expected the summary.");
  const ferries = await core.createLibraryGroup({ name: "Ferries", description: "" });
  await core.assignDocumentGroup(summary.id, ferries.id);
  await core.setAgentsEnabled(true);
  const { pairing, launch } = await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [ferries.id],
    propose: true,
  });
  const agent: Agent = await connectLegacyAgent(launch);
  const { mindId } = structured<{ mindId: string }>(
    await agent.callTool({
      name: "create_mind",
      arguments: {
        title: "Ferry report",
        folderId: ferries.id,
        markdown: `${CROSSINGS} ${FUEL}`,
      },
    }),
  );
  const { passages } = structured<{ passages: { passageId: string; text: string }[] }>(
    await agent.callTool({ name: "read_passages", arguments: { documentId: summary.id } }),
  );
  const passageId = passages.find((each) => each.text.includes(QUOTE))?.passageId;
  const { citations } = structured<{ citations: { cite: string | null }[] }>(
    await agent.callTool({
      name: "cite",
      arguments: {
        citations: [
          { passageId, quote: QUOTE },
          { passageId, quote: CROSSINGS },
        ],
      },
    }),
  );
  const [fuelCite, crossingCite] = citations.map((each) =>
    each.cite?.startsWith("[cite:") ? each.cite : `[cite:${each.cite}]`,
  );
  const { task, sentences } = structured<{
    task: string;
    sentences: { n: number; text: string }[];
  }>(await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }));
  const n = (text: string) => sentences.find((each) => each.text === text)?.n;
  const reported = (await agent.callTool({
    name: "report_check",
    arguments: {
      mindId,
      task,
      results: [
        { n: n(CROSSINGS), verdict: "supported", cites: [crossingCite] },
        {
          n: n(FUEL),
          verdict: "contradicted",
          cites: [fuelCite],
          otherwise: [fuelCite],
          explanation: "The summary gives a rise of about nine per cent, not a doubling.",
        },
      ],
    },
  })) as { isError?: boolean };
  expect(reported.isError ?? false).toBe(false);

  const client = await connectToMind(core, mindId);
  const mark = markedSentences(client.blocks).find((each) => each.check.text === FUEL);
  expect(mark?.check.state).toBe("contradicted");
  expect(mark?.check.evidence?.quote).toBe(QUOTE);
  const asked: AskedSentence = {
    sentence: FUEL,
    verdict: "contradicted",
    quote: QUOTE,
    checkId: mark?.check.id ?? "",
  };
  client.doc.destroy();
  /** Presses the card's fix, and gives the request the program then reads. */
  const fixRequest = async () => {
    await core.askAgent({
      pairingId: pairing.id,
      mindId,
      ask: { kind: "fix", sentences: [asked] },
    });
    const read = structured<{ request: string }>(
      await agent.callTool({ name: "read_request", arguments: {} }),
    );
    return read.request;
  };
  const close = async () => {
    await agent.close();
    core.close();
  };
  return { core, documentId: summary.id, fixRequest, close };
}

describe("a fix for a sentence a connected program reported Contradicted", () => {
  // protects=the card's fix for a sentence a connected program checked and reported takes the quote the check found to the User's AI; fails_when=the request leaves "My Documents say" out though the AI reads the Document the quote is from
  it("takes the quote its check found", async () => {
    const { fixRequest, close } = await reportedContradiction();
    expect(await fixRequest()).toContain(`My Documents say: “${QUOTE}”`);
    await close();
  });

  // protects=once the Document a reported check quoted is deleted, the fix no longer takes its words to the AI; fails_when=the request still holds the deleted Document's quote
  it("leaves the quote out once its Document is deleted", async () => {
    const { core, documentId, fixRequest, close } = await reportedContradiction();
    await core.deleteDocument(documentId);
    const request = await fixRequest();
    expect(request).toContain(FUEL);
    expect(request).not.toContain(QUOTE);
    await close();
  });
});
