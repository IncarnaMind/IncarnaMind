/**
 * Where a check of every sentence again asked for in chat begins and ends (#3948): a new check the
 * User asks for while an earlier pass is unfinished, and a report of a plain page that comes in
 * after a pass over the same sentences began.
 */
import { writeFile } from "node:fs/promises";
import { beforeAll, describe, expect, it } from "vitest";
import type { OwnAiRunner } from "../../src/core/adapters";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { claimCheckShown } from "../../src/shared/claimChecks";
import { translate } from "../../src/shared/i18n";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel, numberRuns } from "../helpers/checks";
import {
  addAndProcess,
  createSourceFolder,
  waitForProcessing,
  writeSourceFile,
} from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { editMind, readMind, takeResultOff } from "../helpers/minds";
import { type Agent, called, mindIdOf, runner } from "../helpers/ownRunShared";

interface Page {
  task?: string;
  sentences?: { n: number; text: string }[];
  how?: string;
  next?: string | null;
  counts?: Record<string, number>;
  marked?: number;
}

/** A sentence of about 380 characters, so a Note of 80 takes more than one page. */
const longSentence = (at: number) =>
  `Pier ${at} handled ${at * 7 + 3} ships in March while the harbour master logged every berth, ${"the tide gauge, the crane hours and the pilot boarding times for the north quay ".repeat(4)}and filed the log on day ${at}.`;

const LOG = (first: string) => ["# Harbour log", "", first, "", "The quays were busy."].join("\n");

/**
 * A User's Library with the harbour log, and a Note of `sentences` the agent wrote; with `ownAi`,
 * the Check button runs Claude Code through it.
 */
async function library(sentences: readonly string[], ownAi?: OwnAiRunner) {
  const { core } = await startAgentsCore(checkingModel({}, []), ownAi ? { ownAi } : {}, {
    modelSetUp: false,
  });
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
    ...(ownAi && { client: "claude-code" }),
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
      claimSpans(readMind(client), null).map((span) => [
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

/** The number `given` gives the sentence `text` under its task. */
const numberOf = (given: Page, text: string) => {
  const found = given.sentences?.find((each) => each.text === text)?.n;
  if (found === undefined) throw new Error(`The page doesn't give “${text}”.`);
  return found;
};

/** What a report says of the sentences whose result from the check of every sentence again stands. */
const againStands = (numbers: readonly number[]) =>
  translate(
    "en",
    numbers.length === 1 ? "agents.check.againStands.one" : "agents.check.againStands",
    { sentences: numberRuns(numbers) },
  );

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
 * Every page of a check judged `verdict` and reported, from `from` or a call, each next page taken
 * from the report's result or, when it hands none, a call for it; the texts given, the last result
 * and how many results said the check is done.
 */
async function judgeAll(
  agent: Agent,
  mindId: string,
  again: boolean,
  verdict: string,
  from?: Page,
) {
  const given: string[] = [];
  let next = from ?? (await page(agent, "check_mind_yourself", { mindId, again }));
  let last = next;
  let ends = 0;
  while ((next.sentences ?? []).length > 0) {
    given.push(...(next.sentences ?? []).map(({ text }) => text));
    last = await page(agent, "report_check", {
      mindId,
      task: next.task,
      results: all(next, verdict),
    });
    if (last.counts) ends += 1;
    next =
      (last.sentences ?? []).length > 0 || last.counts
        ? last
        : await page(agent, "check_mind_yourself", { mindId, again });
  }
  return { given, last, ends };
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

  // protects=a report of a plain page that comes in after a check of every sentence again was begun over the same sentences never carries the plain check on or ends that pass: the pass's task is its own, the late report lands and hands on the pass's page with its facts, and only the pass's own report says it is done; fails_when=the two pages share a task, the late plain report's result gives counts or hands no page of the pass, or the pass's own report is then not counted or told to call again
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
      expect(late.marked).toBe(1);
      expect(late.counts).toBeUndefined();
      expect(late.task).toBe(again.task);
      expect(late.sentences?.map(({ text }) => text)).toEqual([only]);
      expect(late.next).toBe(
        translate("en", "agents.check.nextOfCheck.one", {
          total: 1,
          numbers: "1",
          task: again.task ?? "",
        }),
      );
      expect(own.counts).toMatchObject({ needLook: 0, ownViews: 1 });
      expect(own.next ?? "").not.toContain(translate("en", "agents.check.againUntracked"));
      expect((await states()).get(only)).toBe("own-view");
    } finally {
      await agent.close();
      await core.close();
    }
  }, 120_000);

  // protects=a report sent again on an earlier page of a check of every sentence again, begun over a plain check, is no report of the plain check: it neither carries the plain check on nor ends the pass, which hands on its next page and says it is done once, on the report of its last page; fails_when=the report sent again gives counts or hands no page of the pass, or the pass says it is done other than once
  it("goes on with a check of every sentence again after a report sent again on its earlier page", async () => {
    const note = Array.from({ length: 80 }, (_, at) => longSentence(at + 1));
    const { core, agent, mindId, states } = await library(note);
    try {
      const plain = await page(agent, "check_mind_yourself", { mindId });
      const first = await page(agent, "check_mind_yourself", { mindId, again: true });
      expect(first.task).not.toBe(plain.task);
      const second = await page(agent, "report_check", {
        mindId,
        task: first.task,
        results: all(first, "own view"),
      });
      const late = await page(agent, "report_check", {
        mindId,
        task: first.task,
        results: all(first, "own view"),
      });
      expect(late.counts).toBeUndefined();
      expect(late.sentences?.[0]?.text).toBe(second.sentences?.[0]?.text);
      const { last, ends } = await judgeAll(agent, mindId, true, "own view", late);
      expect(ends).toBe(1);
      expect(last.counts).toMatchObject({ needLook: 0, ownViews: note.length });
      const after = await states();
      expect([...after.values()].filter((state) => state !== "own-view")).toEqual([]);
    } finally {
      await agent.close();
      await core.close();
    }
  }, 180_000);

  // protects=a report of a plain page that comes in after a check of every sentence again over the same sentences said it is done reopens nothing and replaces none of its results: the pass's results stand, the report says its own weren't kept, and its counts are the pass's; fails_when=the late result replaces the pass's, hands a page or tells the AI to call again, or its counts hold the plain verdict
  it("keeps a finished check of every sentence again's results over a late report of a plain page", async () => {
    const only = longSentence(1);
    const { core, agent, mindId, states } = await library([only]);
    try {
      const plain = await page(agent, "check_mind_yourself", { mindId });
      const again = await page(agent, "check_mind_yourself", { mindId, again: true });
      const own = await page(agent, "report_check", {
        mindId,
        task: again.task,
        results: all(again, "own view"),
      });
      expect(own.counts).toMatchObject({ needLook: 0, ownViews: 1 });
      const late = await page(agent, "report_check", {
        mindId,
        task: plain.task,
        results: all(plain, "not found"),
      });
      expect(late.marked).toBe(0);
      expect(late.sentences ?? []).toEqual([]);
      expect(late.next ?? "").toContain(
        translate("en", "agents.check.againStands.one", { sentences: "1" }),
      );
      expect(late.next ?? "").not.toContain(translate("en", "agents.check.againUntracked"));
      expect(late.counts).toMatchObject({ needLook: 0, ownViews: 1 });
      expect((await states()).get(only)).toBe("own-view");
    } finally {
      await agent.close();
      await core.close();
    }
  }, 120_000);

  // protects=a report of a plain page that comes in while a check of every sentence again begun after it goes on lands only for the sentences the pass has no result for yet, and the pass, going on, says it is done once with its own results; fails_when=the late report replaces a result the pass landed, or the pass ends on a plain verdict or other than once
  it("keeps the results a check of every sentence again landed over a late report of a plain page while it goes on", async () => {
    const note = Array.from({ length: 80 }, (_, at) => longSentence(at + 1));
    const { core, agent, mindId, states } = await library(note);
    try {
      const plain = await page(agent, "check_mind_yourself", { mindId });
      const first = await page(agent, "check_mind_yourself", { mindId, again: true });
      await page(agent, "report_check", {
        mindId,
        task: first.task,
        results: all(first, "own view"),
      });
      const judged = new Set((first.sentences ?? []).map(({ text }) => text));
      const kept = (plain.sentences ?? []).filter(({ text }) => judged.has(text));
      expect(kept.length).toBeGreaterThan(0);
      const late = await page(agent, "report_check", {
        mindId,
        task: plain.task,
        results: all(plain, "not found"),
      });
      expect(late.marked).toBe((plain.sentences ?? []).length - kept.length);
      expect(late.counts).toBeUndefined();
      expect((late.sentences ?? []).length).toBeGreaterThan(0);
      const { last, ends } = await judgeAll(agent, mindId, true, "own view", late);
      expect(ends).toBe(1);
      expect(last.counts).toMatchObject({ needLook: 0, ownViews: note.length });
      const after = await states();
      expect([...after.values()].filter((state) => state !== "own-view")).toEqual([]);
    } finally {
      await agent.close();
      await core.close();
    }
  }, 180_000);

  // protects=a report that gives one sentence twice lands the first of its results, and the facts on the page its result hands on count that sentence as holding this check's result, whichever came first; a check of every sentence again begun after the next plain page keeps its own result for a sentence over a late report of that page giving it twice; fails_when=the facts leave out a sentence holding this check's result, or a late report giving a sentence twice replaces the later check's result for it
  it.each([
    ["not found", "nothing to check"],
    ["nothing to check", "not found"],
  ])(
    "counts a sentence a report gives twice by its first result (%s, then %s)",
    async (firstVerdict, secondVerdict) => {
      const note = Array.from({ length: 80 }, (_, at) => longSentence(at + 1));
      const { core, agent, mindId, states } = await library(note);
      try {
        const twice = (given: Page) => {
          const [one] = given.sentences ?? [];
          if (!one) throw new Error("The page is empty.");
          return [
            { n: one.n, verdict: firstVerdict },
            { n: one.n, verdict: secondVerdict },
            ...all(given, "not found").filter(({ n }) => n !== one.n),
          ];
        };
        const plain = await page(agent, "check_mind_yourself", { mindId });
        const handed = await page(agent, "report_check", {
          mindId,
          task: plain.task,
          results: twice(plain),
        });
        const numbers = (plain.sentences ?? []).map(({ n }) => n);
        expect(handed.next ?? "").toContain(
          translate("en", "agents.check.holds.other", {
            count: numbers.length,
            sentences: translate("en", "agents.check.holdsOfTask", {
              numbers: numberRuns(numbers),
              task: plain.task ?? "",
            }),
          }),
        );
        const [one] = plain.sentences ?? [];
        expect((await states()).get(one?.text ?? "")).toBe(
          firstVerdict === "not found" ? "unsupported" : undefined,
        );

        const passed = new Set<string>();
        let pass = await page(agent, "check_mind_yourself", { mindId, again: true });
        while (!(handed.sentences ?? []).every(({ text }) => passed.has(text))) {
          if ((pass.sentences ?? []).length === 0) throw new Error("The pass ended early.");
          for (const { text } of pass.sentences ?? []) passed.add(text);
          pass = await page(agent, "report_check", {
            mindId,
            task: pass.task,
            results: all(pass, "own view"),
          });
        }
        const late = await page(agent, "report_check", {
          mindId,
          task: handed.task,
          results: twice(handed),
        });
        expect(late.marked).toBe(0);
        expect(late.next ?? "").toContain(againStands((handed.sentences ?? []).map(({ n }) => n)));
        const after = await states();
        for (const { text } of handed.sentences ?? []) expect(after.get(text)).toBe("own-view");
      } finally {
        await agent.close();
        await core.close();
      }
    },
    180_000,
  );

  // protects=a report of a plain page that comes in after a check of every sentence again over the same sentences is done keeps its result for a sentence whose result from that check the User took off since, and says only of the others that their result stands; fails_when=the report's result for that sentence isn't kept, or the report says that sentence's result from the check of every sentence again stands
  it("keeps a late plain report's result for a sentence whose result the User took off after the check of every sentence again", async () => {
    const note = Array.from({ length: 120 }, (_, at) => longSentence(at + 1));
    const fifth = note[4] ?? "";
    const { core, agent, mindId, states } = await library(note);
    try {
      const plain = await page(agent, "check_mind_yourself", { mindId });
      const { ends } = await judgeAll(agent, mindId, true, "own view");
      expect(ends).toBe(1);
      await takeResultOff(await connectToMind(core, mindId), fifth);
      expect((await states()).get(fifth)).toBeUndefined();
      const late = await page(agent, "report_check", {
        mindId,
        task: plain.task,
        results: all(plain, "not found"),
      });
      const taken = numberOf(plain, fifth);
      expect(late.marked).toBe(1);
      expect(late.next ?? "").toContain(
        againStands(all(plain, "").flatMap(({ n }) => (n === taken ? [] : [n]))),
      );
      const after = await states();
      expect(after.get(fifth)).toBe("unsupported");
      expect(after.get(note[0] ?? "")).toBe("own-view");
    } finally {
      await agent.close();
      await core.close();
    }
  }, 180_000);

  // protects=a report of a plain page that comes in after a check of every sentence again over the same sentences is done, on a sentence the User edited since, is refused as the Note having changed and never says that sentence's result stands; the other sentences keep their results; fails_when=the report lands, or says the edited sentence's result from the check of every sentence again stands
  it("never says a late plain report's sentence the User edited since has a result that stands", async () => {
    const note = Array.from({ length: 120 }, (_, at) => longSentence(at + 1));
    const fifth = note[4] ?? "";
    const edited = fifth.replace("Pier 5 handled", "Pier 5 still handled");
    const { core, agent, mindId, states } = await library(note);
    try {
      const plain = await page(agent, "check_mind_yourself", { mindId });
      const { ends } = await judgeAll(agent, mindId, true, "own view");
      expect(ends).toBe(1);
      const client = await connectToMind(core, mindId);
      editMind(client, (blocks) =>
        blocks.map((block) =>
          block.content?.[0]?.text === fifth
            ? { ...block, content: [{ type: "text", text: edited }] }
            : block,
        ),
      );
      await client.settled();
      const late = await called(agent, "report_check", {
        mindId,
        task: plain.task,
        results: all(plain, "not found"),
      });
      expect(late.refused).toBe(true);
      expect(late.text).toContain(translate("en", "agents.check.taskChanged"));
      const after = await states();
      expect(after.get(edited)).toBeUndefined();
      expect(after.get(note[0] ?? "")).toBe("own-view");
      const next = await page(agent, "check_mind_yourself", { mindId });
      expect(next.sentences?.map(({ text }) => text)).toEqual([edited]);
    } finally {
      await agent.close();
      await core.close();
    }
  }, 180_000);

  // protects=a report of a plain page sent again, after the User took off the result its first sending landed for a sentence the check of every sentence again under way has not reached, lands that result again, and says only of the sentences that check reached that their result stands; fails_when=the report keeps no result for that sentence, or names a sentence the check of every sentence again has not reached among those whose result stands
  it("lands a late plain report's result again for a sentence the check of every sentence again has not reached", async () => {
    const note = Array.from({ length: 120 }, (_, at) => longSentence(at + 1));
    const { core, agent, mindId, states } = await library(note);
    try {
      const earlier = await page(agent, "check_mind_yourself", { mindId });
      // Its last four left to report again, the next plain page gives them first, then new ones.
      const plain = await page(agent, "report_check", {
        mindId,
        task: earlier.task,
        results: all(earlier, "not found").slice(0, -4),
      });
      const first = await page(agent, "check_mind_yourself", { mindId, again: true });
      await page(agent, "report_check", {
        mindId,
        task: first.task,
        results: all(first, "own view"),
      });
      const reached = new Set((first.sentences ?? []).map(({ text }) => text));
      const given = plain.sentences ?? [];
      const unreached = given.filter(({ text }) => !reached.has(text));
      const [left] = unreached;
      if (!left) throw new Error("The check of every sentence again reached the whole plain page.");
      const overlap = given.flatMap(({ n, text }) => (reached.has(text) ? [n] : []));
      expect(overlap.length).toBeGreaterThan(0);
      const late = await page(agent, "report_check", {
        mindId,
        task: plain.task,
        results: all(plain, "not found"),
      });
      expect(late.marked).toBe(unreached.length);
      expect(late.next ?? "").toContain(againStands(overlap));
      expect((await states()).get(left.text)).toBe("unsupported");

      await takeResultOff(await connectToMind(core, mindId), left.text);
      expect((await states()).get(left.text)).toBeUndefined();
      const again = await page(agent, "report_check", {
        mindId,
        task: plain.task,
        results: all(plain, "not found"),
      });
      expect(again.next ?? "").toContain(againStands(overlap));
      const after = await states();
      expect(after.get(left.text)).toBe("unsupported");
      for (const { text } of given) {
        expect(after.get(text)).toBe(reached.has(text) ? "own-view" : "unsupported");
      }
    } finally {
      await agent.close();
      await core.close();
    }
  }, 180_000);

  // protects=a report of a plain page heard after a check of every sentence again was done and another check began, a second check of every sentence again or a plain one, is still known as the plain check's: the results of the checks of every sentence again since stand, and the page handed with it says only what holds; fails_when=the report marks the sentences those checks landed, or the result says this check holds results the report replaced
  it.each([
    ["a second check of every sentence again", true],
    ["a plain call", false],
  ])(
    "keeps every later check of every sentence again's results over a plain page's late report, after %s",
    async (_, second) => {
      const note = Array.from({ length: 120 }, (_, at) => longSentence(at + 1));
      const { core, agent, mindId, states } = await library(note);
      try {
        const plain = await page(agent, "check_mind_yourself", { mindId });
        const first = await judgeAll(agent, mindId, true, "own view");
        expect(first.ends).toBe(1);
        let handed: Page | undefined;
        if (second) {
          const begun = await page(agent, "check_mind_yourself", { mindId, again: true });
          handed = await page(agent, "report_check", {
            mindId,
            task: begun.task,
            results: all(begun, "own view"),
          });
          expect(handed.sentences ?? []).not.toEqual([]);
        } else {
          await page(agent, "check_mind_yourself", { mindId });
        }
        const late = await page(agent, "report_check", {
          mindId,
          task: plain.task,
          results: all(plain, "not found"),
        });
        expect(late.marked).toBe(0);
        expect(late.next ?? "").toContain(againStands(all(plain, "").map(({ n }) => n)));
        const after = await states();
        for (const text of note) expect(after.get(text)).toBe("own-view");
        if (handed) {
          expect(late.task).toBe(handed.task);
          // The late page also carries its notice inside the same result bound (#3941), so it may
          // hold fewer of the held sentences, never others.
          const lateSentences = late.sentences ?? [];
          expect(lateSentences.length).toBeGreaterThan(0);
          expect(lateSentences).toEqual((handed.sentences ?? []).slice(0, lateSentences.length));
        }
      } finally {
        await agent.close();
        await core.close();
      }
    },
    240_000,
  );

  // protects=two checks of every sentence again of the same sentences give their tasks apart, so a report of the first heard while the second goes on is never counted in the second; fails_when=the two give one task, or that report ends the second check
  it("never counts a late report of an earlier check of every sentence again in the one going on", async () => {
    const note = Array.from({ length: 6 }, (_, at) => longSentence(at + 1));
    const { core, agent, mindId, states } = await library(note);
    try {
      const first = await page(agent, "check_mind_yourself", { mindId, again: true });
      const done = await page(agent, "report_check", {
        mindId,
        task: first.task,
        results: all(first, "own view"),
      });
      expect(done.counts).toBeDefined();
      const second = await page(agent, "check_mind_yourself", { mindId, again: true });
      expect(second.task).not.toBe(first.task);
      expect((second.sentences ?? []).map(({ text }) => text)).toEqual(note);
      const late = await page(agent, "report_check", {
        mindId,
        task: first.task,
        results: all(first, "not found"),
      });
      expect(late.counts).toBeUndefined();
      expect(late.task).toBe(second.task);
      expect((late.sentences ?? []).map(({ text }) => text)).toEqual(note);
      const ends = await page(agent, "report_check", {
        mindId,
        task: second.task,
        results: all(second, "own view"),
      });
      expect(ends.counts).toMatchObject({ ownViews: note.length });
      const after = await states();
      for (const text of note) expect(after.get(text)).toBe("own-view");
    } finally {
      await agent.close();
      await core.close();
    }
  }, 120_000);

  // protects=a late plain report after more checks of every sentence again than IncarnaMind keeps before the one going on is refused as a task it doesn't hold, and replaces none of their results; fails_when=the report marks a sentence, or is answered without a refusal
  it("refuses a late report of a check older than the ones it keeps", async () => {
    const note = Array.from({ length: 4 }, (_, at) => longSentence(at + 1));
    const { core, agent, mindId, states } = await library(note);
    try {
      const plain = await page(agent, "check_mind_yourself", { mindId });
      // Each run to its end, so the next call with again: true begins another; 20 is past those kept.
      for (let pass = 0; pass < 20; pass += 1) {
        expect((await judgeAll(agent, mindId, true, "own view")).ends).toBe(1);
      }
      const late = await called(agent, "report_check", {
        mindId,
        task: plain.task,
        results: all(plain, "not found"),
      });
      expect(late.refused).toBe(true);
      expect(late.text).toBe(translate("en", "agents.check.taskUnknown"));
      expect([...(await states()).values()]).toEqual(note.map(() => "own-view"));
    } finally {
      await agent.close();
      await core.close();
    }
  }, 120_000);

  // protects=a chat check's facts line never counts a result a run the Check button started landed on a sentence since, after the User took the chat check's result off it; fails_when=the facts line still counts that sentence as the chat check's
  it("leaves out of a chat check's facts a result the Check button's run landed since", async () => {
    const note = Array.from({ length: 50 }, (_, at) => longSentence(at + 1));
    // The first run judges its first draw and stops; the others stop at once, so some is left.
    const run = runner(async (agent, request) => {
      if (request !== run.runs[0]) return { kind: "finished", reply: "" };
      const mindId = mindIdOf(request);
      const { given } = await called(agent, "check_mind_yourself", { mindId });
      await called(agent, "report_check", {
        mindId,
        task: given.task,
        results: (given.sentences ?? []).map(({ n }) => ({ n, verdict: "own view" })),
      });
      return { kind: "finished", reply: "" };
    });
    const { core, agent, mindId, states } = await library(note, run.adapter);
    try {
      const ended: unknown[] = [];
      core.on("agents.ownCheck", (end) => ended.push(end));
      const first = await page(agent, "check_mind_yourself", { mindId });
      await page(agent, "report_check", {
        mindId,
        task: first.task,
        results: all(first, "not found"),
      });
      const third = note[2] ?? "";
      await takeResultOff(await connectToMind(core, mindId), third);
      await core.checkWithOwnAi(mindId);
      await expect.poll(() => ended.length, { timeout: 30_000 }).toBeGreaterThan(0);
      expect((await states()).get(third)).toBe("own-view");

      const next = await page(agent, "check_mind_yourself", { mindId });
      const kept = (first.sentences ?? []).filter(({ text }) => text !== third);
      expect(next.how ?? "").toContain(
        translate("en", "agents.check.holds.other", {
          count: kept.length,
          sentences: translate("en", "agents.check.holdsOfTask", {
            numbers: numberRuns(kept.map(({ n }) => n)),
            task: first.task ?? "",
          }),
        }),
      );
    } finally {
      await agent.close();
      await core.close();
    }
  }, 120_000);
});
