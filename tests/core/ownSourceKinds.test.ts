/**
 * What a check leaves out of its own evidence, by the kind of item checked (#5070): a Note is no
 * Document, but its snapshot, its exports and the file it was made from are; a handed-over file is
 * one in every version. The User's AI checks each over the Tools it is connected with.
 */
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, test } from "vitest";
import { ALL_SHARED_ID, type Core } from "../../src/core";
import { createFakeAnalysisRuntime } from "../../src/core/analysis/fake";
import { createCanvasFiles } from "../../src/main/canvasFiles";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import {
  makeRunner as conversationRunner,
  setup as conversationSetUp,
  offerIn,
} from "../helpers/checkInConversation";
import { checkingModel } from "../helpers/checks";
import { filesFolderOf } from "../helpers/conversationFilesOn";
import { createTempDataFolder } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToFileCheck } from "../helpers/fileChecks";
import { connectToMind, type MindClient } from "../helpers/mindClient";
import { readMind } from "../helpers/minds";
import { type Agent, called, citeOf } from "../helpers/ownRunShared";
import { paragraph, wordFile } from "../helpers/word";
import { importWordBytes } from "../helpers/wordMinds";

const CLAIM = "The north quay holds 42 boats in winter.";
const OTHER = "The harbour office closes at noon on Sundays.";
const SURVEY = "In winter 42 boats lie at the north quay.";
const LEFT_OUT = /is left out of this check/;
const REFUSED = /can’t support itself|so it is no source for a check/;
const SECONDS = { timeout: 30_000 };

const word = (...lines: string[]) =>
  wordFile({ body: lines.map((each) => paragraph(each)).join("") });

async function started() {
  const runtime = createFakeAnalysisRuntime();
  const { core } = await startAgentsCore(
    checkingModel({}),
    {
      analysisRuntime: runtime,
      canvasFiles: createCanvasFiles(join(await createTempDataFolder(), "Canvases")),
    },
    { modelSetUp: false },
  );
  const sources = await createSourceFolder();
  const [survey] = await addAndProcess(core, [
    await writeSourceFile(sources, "Survey.md", `${SURVEY}\n`),
  ]);
  if (!survey) throw new Error("The survey wasn't added.");
  const coast = await core.createLibraryGroup({ name: "Coast", description: "" });
  await core.assignDocumentGroup(survey.id, coast.id);
  await core.setAgentsEnabled(true);
  const { pairing, launch } = await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [ALL_SHARED_ID],
    propose: true,
  });
  return {
    core,
    runtime,
    sources,
    survey,
    coast,
    pairing,
    agent: await connectLegacyAgent(launch),
  };
}

/** A Document's own handle for `words`, read before any check. */
async function handleIn(agent: Agent, documentId: string, words: string): Promise<string> {
  const { text } = await called(agent, "read_passages", { documentId, cited: true });
  const { passages } = JSON.parse(text) as { passages: { text: string }[] };
  const handle = citeOf(passages.map((each) => each.text).join("\n"), words);
  if (!handle) throw new Error(`No handle before “${words}” in: ${text}`);
  return handle;
}

const documentsReady = (core: Core, count: number) =>
  expect
    .poll(
      async () => (await core.listDocuments()).filter((each) => each.status === "ready").length,
      SECONDS,
    )
    .toBe(count);

/** Draws the check of `targetId`, tries `own` as its sources, then answers `CLAIM` from the survey. */
async function checkedAgainst(
  agent: Agent,
  targetId: string,
  own: readonly { documentId: string; handle: string }[],
  survey: string,
) {
  const { given, text: drawn } = await called(agent, "check_mind_yourself", { mindId: targetId });
  const n = given.sentences?.find((each) => each.text === CLAIM)?.n;
  if (n === undefined) throw new Error(`The check never gave the claim: ${drawn}`);
  const found = await called(agent, "search", { query: CLAIM });
  expect(found.text).toContain("Survey");
  const report = (cites: string[]) =>
    called(agent, "report_check", {
      mindId: targetId,
      task: given.task,
      results: [{ n, verdict: "supported", cites, explanation: "It says so." }],
    });
  for (const { documentId } of own) {
    expect(found.text).not.toContain(documentId);
    const read = await called(agent, "read_passages", { documentId });
    expect(read.refused).toBe(true);
    expect(read.text).toMatch(LEFT_OUT);
  }
  const all = await report([survey, ...own.map((each) => each.handle)]);
  expect(all.text).toMatch(REFUSED);
  await report([survey]);
}

const markOf = async (client: Pick<MindClient, "blocks" | "settled" | "doc">) => {
  await client.settled();
  return claimSpans(readMind(client), null).find(({ check }) => check.text === CLAIM)?.check;
};

beforeAll(async () => {
  await buildAgentShim();
}, 120_000);

describe("what each kind of item leaves out of its own check (#5070)", () => {
  // protects=a Note's snapshot, its exported copy and the Word file it was made from never back its own sentences; fails_when=a Tool returns one of them during the Note's check, or a sentence is Supported with one cited
  test("a Note: its snapshot, its exported copy and the file it was made from", async () => {
    const { core, agent, pairing, coast, survey, sources } = await started();
    const { mindId, client } = await importWordBytes(core, sources, word(CLAIM, OTHER), {
      name: "Quays.docx",
      origin: "own",
      folderId: coast.id,
      addOriginal: true,
    });
    await documentsReady(core, 2);
    await core.setOutputLocation(await createSourceFolder());
    await core.saveMindAsSource(mindId);
    const saved = await core.saveMindExport(mindId, { format: "markdown" });
    if (saved.status !== "saved") throw new Error(`Not exported: ${saved.status}.`);
    const [exported] = await addAndProcess(core, [saved.file.path]);
    if (!exported) throw new Error("The export wasn't added.");
    await documentsReady(core, 4);
    const mine = (await core.listDocuments()).filter((each) => each.id !== survey.id);
    const own = [];
    for (const { id } of mine)
      own.push({ documentId: id, handle: await handleIn(agent, id, CLAIM) });
    const backs = await handleIn(agent, survey.id, SURVEY);

    await core.askAgent({ pairingId: pairing.id, mindId, ask: { kind: "check" } });
    await checkedAgainst(agent, mindId, own, backs);
    expect(await markOf(client)).toMatchObject({
      state: "supported",
      evidence: { documentId: survey.id },
    });
  }, 90_000);

  // protects=a Document left out of a check that the AI may no longer read is never named by the name it has now, by its Passage or its Citation, and still backs nothing; fails_when=cite or report_check says the name the User gave it since
  test("a snapshot no longer shared with the AI: its name now stays untold", async () => {
    const { core, coast, survey, sources } = await started();
    const { mindId, client } = await importWordBytes(core, sources, word(CLAIM, OTHER), {
      name: "Quays.docx",
      origin: "own",
      folderId: coast.id,
      addOriginal: false,
    });
    const snapshot = await core.saveMindAsSource(mindId);
    await core.assignDocumentGroup(snapshot.id, coast.id);
    await documentsReady(core, 2);
    const { pairing, launch } = await core.connectAgent({
      name: "Coast reader",
      client: "claude-code",
      folderIds: [coast.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    const { text } = await called(agent, "read_passages", { documentId: snapshot.id });
    const { passages } = JSON.parse(text) as { passages: { passageId: string }[] };
    const citeIt = () =>
      called(agent, "cite", {
        citations: [{ passageId: passages[0]?.passageId, quote: CLAIM }],
      });
    const token = /\[cite:[^\]]+\]/.exec((await citeIt()).text)?.[0];
    if (!token) throw new Error("The snapshot gave no Citation.");
    const backs = await handleIn(agent, survey.id, SURVEY);

    const kept = await core.createLibraryGroup({ name: "Kept back", description: "" });
    await core.assignDocumentGroup(snapshot.id, kept.id);
    await core.renameDocument(snapshot.id, "Redundancy plan");
    await core.askAgent({ pairingId: pairing.id, mindId, ask: { kind: "check" } });
    const { given } = await called(agent, "check_mind_yourself", { mindId });
    const n = given.sentences?.find((each) => each.text === CLAIM)?.n;
    const cited = await citeIt();
    expect(cited.text).not.toMatch(LEFT_OUT);
    expect(cited.text).not.toContain("Redundancy plan");
    const report = (cites: string[]) =>
      called(agent, "report_check", {
        mindId,
        task: given.task,
        results: [{ n, verdict: "supported", cites, explanation: "It says so." }],
      });
    const refused = await report([backs, token]);
    expect(refused.text).toMatch(REFUSED);
    expect(refused.text).not.toContain("Redundancy plan");
    await report([backs]);
    expect(await markOf(client)).toMatchObject({
      state: "supported",
      evidence: { documentId: survey.id },
    });
  }, 90_000);

  // protects=a handed-over file is no source for its own check, in the version checked or an earlier one, and gives no rows to a run; fails_when=its Document comes back from a Tool, or a sentence cited from its first version stays Supported
  test("a handed-over file the User lets be cited, in both its versions", async () => {
    const { core, runtime, agent, coast, survey } = await started();
    const path = join(await createSourceFolder(), "Quay report.docx");
    const handOver = async (lines: string[]) => {
      await writeFile(path, word(...lines));
      const { text } = await called(agent, "hand_over_file", { path, folderId: coast.id });
      if (!text.startsWith("{")) throw new Error(text);
      const { mindId } = JSON.parse(text) as { mindId: string };
      const documentId = (await core.handedFileOf(mindId))?.file.documentId;
      if (!documentId) throw new Error(`No Document was made: ${text}`);
      return { mindId, documentId };
    };
    const first = await handOver([CLAIM]);
    await documentsReady(core, 2);
    await core.setNotCited(first.documentId, false);
    const early = await handleIn(agent, first.documentId, CLAIM);
    const second = await handOver([CLAIM, OTHER]);
    expect(second.documentId).toBe(first.documentId);
    await expect
      .poll(
        async () => (await called(agent, "read_passages", { documentId: second.documentId })).text,
        SECONDS,
      )
      .toContain(OTHER);
    const backs = await handleIn(agent, survey.id, SURVEY);

    await checkedAgainst(
      agent,
      second.mindId,
      [{ documentId: second.documentId, handle: early }],
      backs,
    );
    const ran = await called(agent, "run_analysis", {
      title: "Count",
      inputs: [{ name: "boats", documentId: second.documentId }],
      code: "print(1)",
    });
    expect(ran.text).toContain("file you can read");
    expect(runtime.jobs).toEqual([]);
    expect(await markOf(await connectToFileCheck(core, second.documentId))).toMatchObject({
      state: "supported",
      evidence: { documentId: survey.id },
    });
  }, 90_000);

  // protects=a Check pressed on a Note, run in its conversation by a program with no background Check, refuses the Note's own snapshot among the laid-out files as a source; fails_when=the sentence is Supported by the snapshot
  test("a Check in the Note's conversation", async () => {
    const said: string[] = [];
    const run = conversationRunner(async (agent, request) => {
      const offer = offerIn(request);
      const folder = filesFolderOf(request);
      if (!offer || !folder) throw new Error("The conversation was given no check.");
      const files = await readdir(join(folder, "library"), { recursive: true });
      const file = files.find((each) => each.includes("Kestrel notes"));
      const [first] = offer.sentences;
      if (!file || !first) throw new Error(`The snapshot isn't laid out: ${files.join(", ")}`);
      expect(await readFile(join(folder, "library", file), "utf8")).toContain(first.text);
      for (let times = 0; times < 2; times += 1) {
        said.push(
          (
            await called(agent, "report_check", {
              mindId: offer.mindId,
              task: offer.task,
              results: [
                {
                  n: first.n,
                  verdict: "supported",
                  cites: [{ file: `library/${file.replaceAll("\\", "/")}`, quote: first.text }],
                },
              ],
            })
          ).text,
        );
      }
      return { kind: "finished", reply: "Done." };
    });
    const { core, bay, mindId, ends, press } = await conversationSetUp(run.adapter);
    const snapshot = await core.saveMindAsSource(mindId);
    await core.assignDocumentGroup(snapshot.id, bay.id);
    await documentsReady(core, 2);
    await press();
    await expect.poll(() => ends.length, SECONDS).toBe(1);
    expect(said[0]).toMatch(REFUSED);
    const client = await connectToMind(core, mindId);
    await client.settled();
    expect(claimSpans(readMind(client), null).map(({ check }) => check)).toEqual([
      expect.objectContaining({ state: "not-checked", reason: "cites-itself" }),
    ]);
  }, 90_000);
});
