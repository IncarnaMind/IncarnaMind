/**
 * Where a check of every sentence again asked for in chat begins and ends (#3948): a new check the
 * User asks for while an earlier pass is unfinished, and a report of a plain page that comes in
 * after a pass over the same sentences began.
 */
import { writeFile } from "node:fs/promises";
import { beforeAll, describe, expect, it } from "vitest";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { claimCheckShown } from "../../src/shared/claimChecks";
import { translate } from "../../src/shared/i18n";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import {
  addAndProcess,
  createSourceFolder,
  waitForProcessing,
  writeSourceFile,
} from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { readMind } from "../helpers/minds";
import { type Agent, called } from "../helpers/ownRunShared";

interface Page {
  task?: string;
  sentences?: { n: number; text: string }[];
  next?: string | null;
  counts?: Record<string, number>;
  marked?: number;
}

/** A sentence of about 380 characters, so a Note of 80 takes more than one page. */
const longSentence = (at: number) =>
  `Pier ${at} handled ${at * 7 + 3} ships in March while the harbour master logged every berth, ${"the tide gauge, the crane hours and the pilot boarding times for the north quay ".repeat(4)}and filed the log on day ${at}.`;

const LOG = (first: string) => ["# Harbour log", "", first, "", "The quays were busy."].join("\n");

/** A User's Library with the harbour log, and a Note of `sentences` the agent wrote. */
async function library(sentences: readonly string[]) {
  const { core } = await startAgentsCore(checkingModel({}, []), {}, { modelSetUp: false });
  const sources = await createSourceFolder();
  const [log] = await addAndProcess(core, [
    await writeSourceFile(sources, "Harbour log.md", LOG(sentences[0] ?? "")),
  ]);
  if (!log) throw new Error("The harbour log wasn't added.");
  const folder = await core.createLibraryGroup({ name: "Harbour", description: "The port." });
  await core.assignDocumentGroup(log.id, folder.id);
  await core.setAgentsEnabled(true);
  const { pairing, launch } = await core.connectAgent({
    name: "Claude Code",
    folderIds: [folder.id],
    propose: true,
  });
  const agent = await connectLegacyAgent(launch);
  const created = await called(agent, "create_mind", {
    title: "Harbour notes",
    folderId: folder.id,
    markdown: sentences.join("\n\n"),
  });
  const { mindId } = created.given as { mindId: string };
  const press = () => core.askAgent({ pairingId: pairing.id, mindId, ask: { kind: "check" } });
  const states = async () => {
    const client = await connectToMind(core, mindId);
    await client.settled();
    const versions = new Map(
      (await core.listDocuments()).map((each) => [each.id, each.contentHash]),
    );
    return new Map(
      claimSpans(readMind(client)).map((span) => [
        span.sentence.text,
        claimCheckShown(span.check, {
          footing: "not-yet-known",
          text: span.sentence.text,
          versions,
          folderId: folder.id,
          scope: null,
        }).state,
      ]),
    );
  };
  return { core, agent, mindId, log, press, states };
}

async function page(agent: Agent, name: string, args: Record<string, unknown>) {
  const call = await called(agent, name, args);
  expect(call.refused, call.text).toBe(false);
  return call.given as Page;
}

const all = (given: Page, verdict: string) =>
  (given.sentences ?? []).map(({ n }) => ({ n, verdict }));

/** A Citation of `quote`, which the harbour log holds word for word. */
async function cited(agent: Agent, quote: string): Promise<string> {
  const { passages } = (await page(agent, "search", { query: quote.slice(0, 60) })) as {
    passages?: { passageId: string }[];
  };
  const { citations } = (await page(agent, "cite", {
    citations: (passages ?? []).map(({ passageId }) => ({ passageId, quote })),
  })) as { citations?: { cite: string | null }[] };
  const found = citations?.find((each) => each.cite !== null)?.cite;
  if (!found) throw new Error(`No Passage holds “${quote}”.`);
  return found;
}

/**
 * Every page of a check judged `verdict` and reported, each next page taken from the report's
 * result or, when it hands none, a call for it; the texts given and the last result.
 */
async function judgeAll(agent: Agent, mindId: string, again: boolean, verdict: string) {
  const given: string[] = [];
  let next = await page(agent, "check_mind_yourself", { mindId, again });
  let last = next;
  while ((next.sentences ?? []).length > 0) {
    given.push(...(next.sentences ?? []).map(({ text }) => text));
    last = await page(agent, "report_check", {
      mindId,
      task: next.task,
      results: all(next, verdict),
    });
    next =
      (last.sentences ?? []).length > 0 || last.counts
        ? last
        : await page(agent, "check_mind_yourself", { mindId, again });
  }
  return { given, last };
}

describe("where a check of every sentence again begins and ends (#3948)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 120_000);

  // protects=a check the User asks for again while an earlier check of every sentence again is unfinished says it is done only once every sentence has a result that stands: results of the earlier pass that still stand count, and a sentence it judged whose Document changed since is given again; fails_when=the new check ends with counts while a sentence's result rests on a Document that changed after it was judged, or a sentence has no result of a check of every sentence again
  it("gives a new check every sentence that needs a result, after an unfinished pass", async () => {
    const note = Array.from({ length: 80 }, (_, at) => longSentence(at + 1));
    const [first] = note;
    if (!first) throw new Error("The Note is empty.");
    const { core, agent, mindId, log, press, states } = await library(note);
    try {
      await press();
      await judgeAll(agent, mindId, false, "not found");

      const again = await page(agent, "check_mind_yourself", { mindId, again: true });
      expect(again.sentences?.[0]?.text).toBe(first);
      const cite = await cited(agent, first);
      const handed = await page(agent, "report_check", {
        mindId,
        task: again.task,
        results: [
          { n: 1, verdict: "supported", cites: [cite] },
          ...all(again, "own view").slice(1),
        ],
      });
      expect(handed.counts).toBeUndefined();
      expect((await states()).get(first)).toBe("supported");

      await writeFile(log.path, LOG("The quays were quiet."));
      await core.reconcileDocuments();
      await waitForProcessing(core, [log.id]);
      expect((await states()).get(first)).not.toBe("supported");

      await press();
      const { given, last: next } = await judgeAll(agent, mindId, true, "own view");
      expect(next.counts).toBeDefined();
      expect(given).toContain(first);
      const after = await states();
      expect([...after.values()].filter((state) => state !== "own-view")).toEqual([]);
    } finally {
      await agent.close();
      await core.close();
    }
  }, 180_000);

  // protects=a report of a plain page that comes in after a check of every sentence again was begun over the same sentences counts in the plain check, never toward that pass: the pass's task is its own, the plain check, carried on, ends on its own verdict, and the pass's report still lands and is told to go on with again: true; fails_when=the two pages share a task, the late report's counts hold the pass's verdict, or the pass's report doesn't land
  it("never ends a check of every sentence again on a late report of a plain page", async () => {
    const only = longSentence(1);
    const { core, agent, mindId, states } = await library([only]);
    try {
      const plain = await page(agent, "check_mind_yourself", { mindId });
      const again = await page(agent, "check_mind_yourself", { mindId, again: true });
      const late = await page(agent, "report_check", {
        mindId,
        task: plain.task,
        results: all(plain, "not found"),
      });
      const own = await page(agent, "report_check", {
        mindId,
        task: again.task,
        results: all(again, "own view"),
      });
      expect(again.task).not.toBe(plain.task);
      // Before the pass landed anything, a report of the plain check carries that check on (#3948).
      expect(late.counts).toMatchObject({ needLook: 1, ownViews: 0 });
      expect(own.marked).toBe(1);
      expect(own.counts).toBeUndefined();
      expect(own.next).toBe(translate("en", "agents.check.againUntracked"));
      expect((await states()).get(only)).toBe("own-view");
    } finally {
      await agent.close();
      await core.close();
    }
  }, 120_000);
});
