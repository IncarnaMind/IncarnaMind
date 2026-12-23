/**
 * A call that changes language halfway (#5036): a search finds only the language it is in, so an
 * English note on something said in the Chinese half came back "not found". A check says which
 * languages its Documents are in, and a "not found" waits once for a search in each of them.
 */
import { beforeAll, describe, expect, test } from "vitest";
import { createOtherLanguageSearch, searchesIn } from "../../src/core/agents/otherLanguageSearch";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { buildAgentShim, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, readMind, writeMind } from "../helpers/minds";
import { type Agent, called, citeOf, type Given, mindIdOf, runner } from "../helpers/ownRunShared";

beforeAll(async () => {
  await buildAgentShim();
}, 120_000);

const DEPOTS = ["Aldermoor", "Birkfield", "Castlewick", "Dunmere", "Eastbrook", "Farrowdale"];
const DEPOTS_ZH = ["格伦海斯", "霍姆伯里", "因弗利特", "金斯马什", "兰索恩", "米尔黑文"];
const MANAGER_ZH = "兰索恩站的站长希望培训不要放在装货时间。";
const CALL = [
  ...DEPOTS.map(
    (depot, at) =>
      `The next one is ${depot}. How many vehicles are there? There are ${at + 9} vehicles at ${depot} and the loading starts at five in the morning. We can sort the gates before the vehicles arrive, so the queue at ${depot} should be shorter than it is now.`,
  ),
  ...DEPOTS_ZH.map(
    (depot, at) =>
      `下一个是${depot}站，那边有多少辆车？${depot}站有 ${at + 9} 辆车，早上五点开始装货。RouteDesk 可以在车到之前就分好装卸口，${depot}站的排队时间应该会缩短。${depot}站的站长希望培训不要放在装货时间。`,
  ),
].join("\n\n");

const SAID_IN_CHINESE = "The Langthorne manager asked for no training during loading.";
const NEVER_SAID = "The Langthorne manager asked for a second loading dock.";

/** Checks one sentence against the call; `judge` answers each page and may search first. */
async function check(
  sentence: string,
  judge: (agent: Agent, given: Given) => Promise<Record<string, unknown>[]>,
  files: Record<string, string> = { "Call.md": CALL },
  /** How many pages each run answers before it stops. */
  pagesARun = 10,
) {
  const pages: Given[] = [];
  const how: string[] = [];
  const { adapter: ownAi } = runner(async (agent, request) => {
    const mindId = mindIdOf(request);
    let given: Given = (await called(agent, "check_mind_yourself", { mindId })).given;
    for (let at = 0; at < pagesARun && given.task && given.sentences?.length; at += 1) {
      pages.push(given);
      how.push([(given as { how?: string }).how, (given as { more?: string }).more].join("\n"));
      const results = await judge(agent, given);
      const reported = await called(agent, "report_check", { mindId, task: given.task, results });
      // What it couldn't take is reported again with the same task.
      given = reported.given.unreported?.length
        ? { ...given, next: reported.given.next }
        : reported.given;
    }
    return { kind: "finished", reply: "" };
  });
  const { core } = await startAgentsCore(checkingModel({}, []), { ownAi }, { modelSetUp: false });
  const sources = await createSourceFolder();
  const paths: string[] = [];
  for (const [name, words] of Object.entries(files))
    paths.push(await writeSourceFile(sources, name, words));
  const added = await addAndProcess(core, paths);
  const folder = await core.createLibraryGroup({ name: "Rollout", description: "" });
  for (const { id } of added) await core.assignDocumentGroup(id, folder.id);
  await core.setAgentsEnabled(true);
  await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [folder.id],
    propose: true,
  });
  const mind = await core.createMind({ title: "Rollout notes", folderId: folder.id });
  const client = await connectToMind(core, mind.id);
  writeMind(client, [note(sentence)]);
  await client.settled();
  const ends: unknown[] = [];
  core.on("agents.ownCheck", (end) => ends.push(end));
  expect(await core.checkWithOwnAi(mind.id)).toMatchObject({ kind: "started" });
  await expect.poll(() => ends.length, { timeout: 30_000 }).toBe(1);
  await client.settled();
  const states = claimSpans(readMind(client), null).map(({ check }) => check.state);
  return { pages, how, states };
}

const notFound = async (_agent: Agent, given: Given) =>
  (given.sentences ?? []).map(({ n }) => ({ n, verdict: "not found", explanation: "None says." }));

test("an English note on what was said in Chinese is found once it is searched for in Chinese", async () => {
  let told = "";
  let pagesSeen = 0;
  const { pages, how, states } = await check(SAID_IN_CHINESE, async (agent, given) => {
    const [sentence] = given.sentences ?? [];
    if (!sentence) return [];
    if (pagesSeen++ === 0) return notFound(agent, given);
    told = JSON.stringify(given);
    const found = await called(agent, "search", {
      query: "兰索恩站 站长 培训 装货时间",
      cited: true,
    });
    const cite = (found.given.passages ?? [])
      .map(({ text }) => citeOf(text, MANAGER_ZH))
      .find(Boolean);
    return [{ n: sentence.n, verdict: "supported", cites: [cite] }];
  });
  expect(pages).toHaveLength(2);
  expect(how[0]).toContain("The Documents are in Chinese and English");
  expect(told).toContain("search for this sentence in Chinese");
  expect(states).toEqual(["supported"]);
});

test("a second “not found” stands, and one searched for in both is never asked again", async () => {
  const twice = await check(NEVER_SAID, notFound);
  expect(twice.pages).toHaveLength(2);
  expect(twice.states).toEqual(["unsupported"]);
  const searched = await check(NEVER_SAID, async (agent, given) => {
    await called(agent, "search", { query: "兰索恩站 第二个装卸口" });
    return notFound(agent, given);
  });
  expect(searched.pages).toHaveLength(1);
  expect(searched.states).toEqual(["unsupported"]);
});

test("a run that takes over from one that gave up isn't asked for the same sentence again", async () => {
  const { pages, states } = await check(NEVER_SAID, notFound, { "Call.md": CALL }, 1);
  expect(pages).toHaveLength(2);
  expect(states).toEqual(["unsupported"]);
});

test("Documents in one language say nothing of it, and a “not found” stands at once", async () => {
  const { pages, how } = await check(NEVER_SAID, notFound, {
    "Call.md": CALL.slice(0, CALL.indexOf("下一个")),
  });
  expect(pages).toHaveLength(1);
  expect(how[0]).not.toContain("The Documents are in");
});

describe("which language a few words look in", () => {
  test.each([
    ["培训 装货时间", "Chinese", true],
    ["RouteDesk 培训", "English", false],
    ["Langthorne training", "English", true],
    ["Langthorne training", "Chinese", false],
    ["les frais sont payés pour une des factures", "English", false],
    ["the fee is paid", "English", true],
  ])("%s in %s: %s", (words, language, looks) => {
    expect(searchesIn(words, language)).toBe(looks);
  });

  test("a search before the last report counts for that report only", () => {
    const search = createOtherLanguageSearch(() => [
      { language: "English", documents: 2 },
      { language: "Chinese", documents: 1 },
    ]);
    const held: [number, string][] = [];
    const report = (n: number) =>
      search.searchedResults(
        undefined,
        [{ n, verdict: "not-found" }],
        null,
        () => `b${n}\u00000\u0000Depot ${n} opens in May.\u0000`,
        (at, languages) => held.push([at, languages]),
      );
    search.searched("五月 开放");
    expect(report(1)).toHaveLength(1);
    expect(report(2)).toHaveLength(0);
    expect(held).toEqual([[2, "Chinese"]]);
    expect(report(2)).toHaveLength(1);
  });
});
