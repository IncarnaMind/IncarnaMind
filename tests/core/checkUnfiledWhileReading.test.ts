/**
 * A Check pressed on a Note in no Folder, run on the AI given "Not in a Folder", while a PDF it
 * was given still has scanned pages being read and another Document couldn't be read (#4292,
 * #3289). The PDF counts as given and read; the sentence it might back is held Not checked yet,
 * naming it, rather than Not found; only the Document that couldn't be read is left out. A PDF
 * the AI wasn't given holds nothing: once read, the AI still couldn't search it.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { type Core, DATABASE_FILE, type Document, type TextRecognizer } from "../../src/core";
import type { OwnAiRunner } from "../../src/core/adapters";
import { NOT_IN_A_FOLDER_ID, type OwnAiCheckEnd } from "../../src/core/api";
import { createFakeTextRecognizer } from "../../src/core/documents/scan/fake";
import { openDatabase } from "../../src/core/storage";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { checkedScope } from "../../src/shared/claimChecks";
import { setMindScope } from "../../src/shared/mindScope";
import { checkUnreadOf } from "../../src/shared/unreadFiles";
import { agentsAdapter, buildAgentShim, connectLegacyAgent } from "../helpers/agents";
import { createTempDataFolder, NO_MODEL_FILES, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { fillDisk } from "../helpers/fullDisk";
import { connectToMind } from "../helpers/mindClient";
import { note, readMind, writeMind } from "../helpers/minds";
import { buildPdf } from "../helpers/pdf";
import { structured } from "../helpers/scanChecks";

const CLAIM = "Quokkas live on the island.";
const picture = readFileSync(join(import.meta.dirname, "../fixtures/scans/en-clean.jpg"));

/** Reads the scanned page only once the test lets it, so the PDF stays part-read meanwhile. */
function heldRecognizer(): TextRecognizer {
  const fake = createFakeTextRecognizer({
    script: { pages: { 2: { lines: ["The scanned page says quokkas live on the island."] } } },
  });
  const never = new Promise<never>(() => {});
  return {
    load: (files) => fake.load(files),
    read: () => never,
    readFile: (file, page) => fake.readFile(file, page),
    close: () => fake.close(),
  };
}

function waitFor(core: Core, check: (documents: Document[]) => boolean): Promise<void> {
  return new Promise((resolve) => {
    const stop = core.on("document.status", attempt);
    function attempt() {
      void core.listDocuments().then((documents) => {
        if (!check(documents)) return;
        stop();
        resolve();
      });
    }
    attempt();
  });
}

/** The AI searches for the sentence it is given, finds nothing, and says so. */
const notFound: OwnAiRunner["run"] = async (request) => {
  request.started?.();
  const agent = await connectLegacyAgent(request.server);
  try {
    const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
    const given = structured<{ task: string; sentences: { n: number }[] }>(
      await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
    );
    await agent.callTool({ name: "search", arguments: { query: "quokkas island" } });
    await agent.callTool({
      name: "report_check",
      arguments: {
        mindId,
        task: given.task,
        results: [{ n: given.sentences[0]?.n ?? 1, verdict: "not found", cites: [] }],
      },
    });
  } finally {
    await agent.close();
  }
  return { kind: "finished", reply: "Checked." };
};

/** `pdfOutOfReach`: the PDF is in a Folder the AI wasn't given, and Tides is in no Folder. */
async function setup(pdfOutOfReach = false) {
  const dataDir = await createTempDataFolder();
  const sources = await createSourceFolder();
  const core = startCore(dataDir, {
    ownAi: {
      choosesModes: (client) => client === "claude-code",
      installed: async () => true,
      preflightFresh: async () => true,
      status: async () => ({ kind: "ready" }),
      run: notFound,
      purge: async () => true,
    },
    agents: { ...(await agentsAdapter(dataDir)), shimScript: await buildAgentShim() },
    textRecognizer: heldRecognizer(),
    textRecognitionModelSource: NO_MODEL_FILES,
  });
  onTestFinished(() => core.close());
  const coast = await core.createLibraryGroup({ name: "Coast", description: "" });
  const [blank, tides] = await addAndProcess(core, [
    await writeSourceFile(sources, "Blank.md", "   \n"),
    await writeSourceFile(sources, "Tides.md", "# Tides\n\nNeap tides come between springs.\n"),
  ]);
  const {
    documents: [harbour],
  } = await core.addDocuments([
    await writeSourceFile(
      sources,
      "Harbour plan.pdf",
      buildPdf([{ lines: ["The harbour plan names wombat berths."] }, { scan: picture }]),
    ),
  ]);
  if (!blank || !tides || !harbour) throw new Error("Documents were not added.");
  await waitFor(core, (documents) =>
    documents.some((each) => each.id === harbour.id && each.stillReading !== undefined),
  );
  await core.assignDocumentGroup(pdfOutOfReach ? harbour.id : tides.id, coast.id);
  await core.setOwnAiProgram("claude-code", true);
  const pairing = (await core.getAgents()).pairings.find((each) => each.client === "claude-code");
  if (!pairing) throw new Error("Claude Code pairing missing.");
  await core.updateAgent(pairing.id, { folderIds: [NOT_IN_A_FOLDER_ID] });
  const ended: OwnAiCheckEnd[] = [];
  core.on("agents.ownCheck", (end) => ended.push(end));
  return { core, pairing, blank, harbour, ended, dataDir };
}

describe("a Check on a Note in no Folder while a PDF it was given is still read (#4292, #3289)", () => {
  it("keeps a refused source beside the results after reopening", async () => {
    const env = await setup(true);
    const mind = await env.core.createMind({ title: "Unfiled plan" });
    const client = await connectToMind(env.core, mind.id);
    writeMind(client, [note(CLAIM)]);
    await client.settled();
    const free = fillDisk(env.dataDir, ["passages"]);
    const db = openDatabase(join(env.dataDir, DATABASE_FILE));
    db.run(`CREATE TRIGGER refuse_failure BEFORE UPDATE ON documents
      WHEN NEW.status = 'failed' BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END`);
    let request = "";
    try {
      const sources = await createSourceFolder();
      const [source] = (
        await env.core.addDocuments([
          await writeSourceFile(sources, "Island.md", `# Island\n\n${CLAIM}`),
        ])
      ).documents;
      if (!source) throw new Error("The source was not added.");
      await waitFor(env.core, (documents) =>
        documents.some((each) => each.id === source.id && each.status === "failed"),
      );
      expect((await env.core.checkWithOwnAi(mind.id)).kind).toBe("started");
      await expect.poll(() => env.ended.some((end) => end.mindId === mind.id)).toBe(true);
      await client.settled();
      const [mark] = claimSpans(readMind(client), null).map((span) => span.check);
      expect(mark?.state).toBe("unsupported");
      request = mark?.request ?? "";
      expect(checkUnreadOf(client.doc, [request])).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            documentId: source.id,
            name: "Island.md",
            reason: "not-saved",
          }),
        ]),
      );
    } finally {
      db.run("DROP TRIGGER refuse_failure");
      db.close();
      free();
    }
    await env.core.close();
    const reopened = startCore(env.dataDir);
    onTestFinished(() => reopened.close());
    const again = await connectToMind(reopened, mind.id);
    expect(claimSpans(readMind(again), null)[0]?.check.state).toBe("unsupported");
    expect(checkUnreadOf(again.doc, [request])).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: "Island.md", reason: "not-saved" })]),
    );
  }, 60_000);
  // protects=the part-read PDF counts as given and read, and the sentence it might back is held Not checked yet naming it; fails_when=the PDF is named as not read, left out of what was searched, or the sentence is Not found; no_claim=the renderer's chip, whose rule is status-based and tested in noteAskScopeChip.
  it.each([
    ["with no Search scope of its own", false],
    ["with a Search scope naming both", true],
  ])("holds the sentence and leaves out only what couldn't be read, %s", async (_label, scoped) => {
    const env = await setup();
    const mind = await env.core.createMind({ title: "Unfiled plan" });
    const client = await connectToMind(env.core, mind.id);
    writeMind(client, [note(CLAIM)]);
    if (scoped) {
      const documentIds = [env.harbour.id, env.blank.id];
      setMindScope(client.doc, { folderIds: [], tagIds: [], documentIds });
    }
    await client.settled();
    expect(await env.core.checkReach(mind.id)).toEqual({ agent: env.pairing.name, documents: 1 });

    expect((await env.core.checkWithOwnAi(mind.id)).kind).toBe("started");
    await expect.poll(() => env.ended.some((end) => end.mindId === mind.id)).toBe(true);
    expect(env.ended.find((end) => end.mindId === mind.id)).toMatchObject({ problem: null });
    await client.settled();
    const [mark] = claimSpans(readMind(client), null).map((span) => span.check);
    expect(mark).toMatchObject({
      state: "not-checked",
      reason: "pages-reading",
      detail: "Harbour plan",
    });
    if (scoped) {
      expect(mark && checkedScope(mark.scope)?.documentIds).toEqual([env.harbour.id]);
    }
  });

  it("doesn't hold it for a PDF still read in a Folder the AI wasn't given", async () => {
    const env = await setup(true);
    const mind = await env.core.createMind({ title: "Unfiled plan" });
    const client = await connectToMind(env.core, mind.id);
    writeMind(client, [note(CLAIM)]);
    await client.settled();
    expect((await env.core.checkWithOwnAi(mind.id)).kind).toBe("started");
    await expect.poll(() => env.ended.some((end) => end.mindId === mind.id)).toBe(true);
    await client.settled();
    const [mark] = claimSpans(readMind(client), null).map((span) => span.check);
    expect(mark).toMatchObject({ state: "unsupported" });
    expect(mark?.reason).not.toBe("pages-reading");
  });
});
