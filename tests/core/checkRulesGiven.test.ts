/**
 * A check's rules go to a run once, with its first sentences, and again once more than
 * `RULES_KEPT_TOKENS` of results have gone to it since (#3948): every other page of sentences says
 * that the rules were given and how to have them again, so that a model never judges a sentence
 * without them unknowingly. A page the AI asked for in chat comes in the result of the report
 * before it, and a sentence is too long, or not, the same way whether its page holds the rules.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { RULES_GIVEN, rulesGivenLine } from "../../src/core/agents/ownCheck";
import { RESULT_BYTES, RESULT_TOKENS, resultSize } from "../../src/core/agents/resultBound";
import { translate } from "../../src/shared/i18n";
import {
  agentsAdapter,
  buildAgentShim,
  connectLegacyAgent,
  startAgentsCore,
} from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { createMemoryKeychain, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { editMind } from "../helpers/minds";
import { scriptedModels } from "../helpers/models";
import { noteCheckView } from "../helpers/noteCheckView";
import { type Agent, called, type Given, runner, written } from "../helpers/ownRunShared";

const RULES = "Judge every sentence below by these rules";
const KEPT = 30_000;

/** A page of a check as the agent reads it, from `check_mind_yourself` or a report's result. */
interface Page extends Given {
  how?: string;
  more?: string;
  documentId?: string;
  counts?: Record<string, number>;
  notRead?: string;
}

const tokensOf = (given: unknown) => resultSize(given as object).tokens;

/** A sentence of about 380 characters with no end inside it, numbered so no two are alike. */
const longSentence = (at: number) =>
  `Pier ${at} handled ${at * 7 + 3} ships in March while the harbour master logged every berth, ${"the tide gauge, the crane hours and the pilot boarding times for the north quay ".repeat(4)}and filed the log on day ${at}.`;

/** A connection to a User's Library, with a Note of `sentences` this agent wrote. */
async function library(sentences: readonly string[]) {
  const model = checkingModel({}, []);
  const keychain = createMemoryKeychain();
  const { core, dataDir } = await startAgentsCore(model, { keychain }, { modelSetUp: false });
  const sources = await createSourceFolder();
  const [harbour] = await addAndProcess(core, [
    await writeSourceFile(
      sources,
      "Harbour log.md",
      [
        "# Harbour log",
        "",
        ...Array.from({ length: 160 }, (_, at) => longSentence(at + 1000)),
      ].join("\n\n"),
    ),
  ]);
  if (!harbour) throw new Error("The harbour log wasn't added.");
  const folder = await core.createLibraryGroup({ name: "Harbour", description: "The port." });
  await core.assignDocumentGroup(harbour.id, folder.id);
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
  return { core, dataDir, keychain, model, folder, pairing, launch, agent, mindId, harbour };
}

/** What the agent is given by one call, and how many tokens of results that was. */
async function page(agent: Agent, name: string, args: Record<string, unknown>) {
  const call = await called(agent, name, args);
  expect(call.refused, call.text).toBe(false);
  return { given: call.given as Page, tokens: tokensOf(call.given) };
}

/** Every sentence of `given` reported not found, which needs no Citation. */
const notFound = (given: Page) =>
  (given.sentences ?? []).map((sentence) => ({ n: sentence.n, verdict: "not found" }));

const report = (agent: Agent, mindId: string, given: Page) =>
  page(agent, "report_check", { mindId, task: given.task, results: notFound(given) });

const EARLIER = "Earlier in this check";

/**
 * What one check gave out, under which tasks, the last given last, and which of its sentences a
 * report landed, as a test saw them: what its stand line must say.
 */
function checkRecord() {
  const tasks = new Map<string, Set<string>>();
  const landed = new Set<string>();
  return {
    gave(given: Page) {
      const texts = (given.sentences ?? []).map(({ text }) => text);
      if (!given.task || texts.length === 0) return;
      const of = tasks.get(given.task) ?? new Set<string>();
      for (const text of texts) of.add(text);
      tasks.delete(given.task);
      tasks.set(given.task, of);
    },
    landed(given: Page) {
      for (const { text } of given.sentences ?? []) landed.add(text);
    },
    stand() {
      const task = [...tasks.keys()].at(-1) ?? "";
      const given = new Set([...tasks.values()].flatMap((texts) => [...texts])).size;
      const count = landed.size;
      if (tasks.size > 1) {
        return translate("en", "agents.check.reportedStandTasks", {
          given,
          tasks: tasks.size,
          task,
          count,
        });
      }
      return translate(
        "en",
        given === 1 ? "agents.check.reportedStand.one" : "agents.check.reportedStand.other",
        { given, task, count },
      );
    },
  };
}

const withinBound = (given: Page) => {
  const size = resultSize(given);
  expect(size.tokens).toBeLessThanOrEqual(RESULT_TOKENS);
  expect(size.bytes).toBeLessThanOrEqual(RESULT_BYTES);
};

const PIERS = Array.from({ length: 220 }, (_, at) => longSentence(at + 1));

describe("a check asked for in chat gives its rules once (#3948)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 120_000);

  // protects=a check asked for in chat hands its next page in the report's result, saying the rules were given instead of giving them again, until every sentence has a result; fails_when=a report's result holds no next page, or a page in it repeats the rules or says nothing of them
  it("hands each next page on in the report's result, with the line that the rules were given", async () => {
    const { core, agent, mindId } = await library(PIERS);
    try {
      const first = await page(agent, "check_mind_yourself", { mindId });
      expect(first.given.how).toContain(RULES);
      expect(first.given.more).toContain(
        "report these with report_check, whose result gives the next",
      );
      const given = new Set<string>();
      let calls = 1;
      for (let next = first.given; (next.sentences ?? []).length > 0; ) {
        for (const sentence of next.sentences ?? []) {
          expect(given.has(sentence.text)).toBe(false);
          given.add(sentence.text);
        }
        const reported = await report(agent, mindId, next);
        calls += 1;
        withinBound(reported.given);
        if ((reported.given.sentences ?? []).length > 0) {
          expect(reported.given.how).toBe(RULES_GIVEN);
        } else {
          expect(reported.given.how).toBeUndefined();
        }
        next = reported.given;
      }
      expect(given.size).toBe(PIERS.length);
      // One call for the rules, then one report a page: the pages without the rules hold more.
      expect(calls).toBeLessThan(6);
    } finally {
      await agent.close();
      await core.close();
    }
  }, 120_000);

  // protects=in a check of every sentence again, a page handed on in a report's result says to ask for the rules with again: true, and that call gives them with the held sentences; fails_when=the page's line or its count of what remains leaves out again: true, so the call would start a check of the rest instead
  it("says again: true on a page of a check of every sentence again", async () => {
    const { core, agent, mindId } = await library(PIERS);
    try {
      for (
        let next = (await page(agent, "check_mind_yourself", { mindId })).given;
        (next.sentences ?? []).length > 0;
      ) {
        next = (await report(agent, mindId, next)).given;
      }
      const first = await page(agent, "check_mind_yourself", { mindId, again: true });
      expect(first.given.how).toContain(RULES);
      const second = await report(agent, mindId, first.given);
      expect(second.given.how).toBe(rulesGivenLine(true));
      expect(second.given.more).toContain("again: true");
      const held = (second.given.sentences ?? []).map(({ text }) => text);
      expect(held.length).toBeGreaterThan(0);
      const again = await page(agent, "check_mind_yourself", { mindId, again: true });
      expect(again.given.how).toContain(RULES);
      const shown = (again.given.sentences ?? []).map(({ text }) => text);
      expect(shown.length).toBeGreaterThan(0);
      expect(shown).toEqual(held.slice(0, shown.length));
    } finally {
      await agent.close();
      await core.close();
    }
  }, 120_000);

  // protects=a run that lost the rules, or a subagent on the same connection, calls check_mind_yourself mid-check and is given the rules with the sentences the report's page held; fails_when=the call gives other sentences, or none, or no rules
  it("gives the rules with the held sentences to a check_mind_yourself call mid-check", async () => {
    const { core, agent, mindId } = await library(PIERS);
    try {
      const first = await page(agent, "check_mind_yourself", { mindId });
      const second = await report(agent, mindId, first.given);
      expect(second.given.how).toBe(RULES_GIVEN);
      const held = (second.given.sentences ?? []).map(({ n, text }) => ({ n, text }));
      expect(held.length).toBeGreaterThan(0);
      const again = await page(agent, "check_mind_yourself", { mindId });
      expect(again.given.how).toContain(RULES);
      const shown = (again.given.sentences ?? []).map(({ n, text }) => ({ n, text }));
      expect(shown.length).toBeGreaterThan(0);
      expect(shown).toEqual(held.slice(0, shown.length));
    } finally {
      await agent.close();
      await core.close();
    }
  }, 120_000);

  // protects=any check_mind_yourself call that carries a check on, once a result of it landed, named task or not, on the AI's connection or a new one (another chat, a reconnect), says how many sentences this check gave out, under which tasks (the last named), and for how many of them it holds a result that stands, before the sentences still to judge; the first call and a call before any result landed say nothing of them; fails_when=a call that carries the check on after a result landed isn't told, or is told a count or a task other than those this check gave out and holds, or a call before any landed is told results stand
  it.each([false, true])(
    "says what this check gave out and holds to any call that carries it on (new connection: %s)",
    async (reconnect) => {
      const { core, agent, launch, mindId } = await library(PIERS);
      const other = reconnect ? await connectLegacyAgent(launch) : agent;
      const stillToJudge = translate("en", "agents.check.stillToJudge");
      const record = checkRecord();
      const ask = async (on: Agent, args: Record<string, unknown>) => {
        const { given } = await page(on, "check_mind_yourself", { mindId, ...args });
        withinBound(given);
        record.gave(given);
        return given;
      };
      const tell = async (on: Agent, given: Page) => {
        const handed = (await report(on, mindId, given)).given;
        record.landed(given);
        record.gave(handed);
        return handed;
      };
      try {
        const first = await ask(agent, {});
        expect(first.how).not.toContain(EARLIER);
        const before = await ask(agent, { task: first.task });
        expect(before.how).not.toContain(EARLIER);
        const handed = await tell(agent, first);
        const firstCount = (first.sentences ?? []).length;

        const facts = record.stand();
        const plain = await ask(other, {});
        expect(plain.how).toContain(`${facts} ${stillToJudge}`);
        expect(plain.how).toContain(`and holds a result for ${firstCount} of them.`);
        expect(plain.sentences?.[0]?.text).toBe(handed.sentences?.[0]?.text);

        const named = record.stand();
        const later = await ask(other, { task: handed.task });
        expect(later.how).toContain(`${named} ${stillToJudge}`);
        const thirdHanded = await tell(other, later);
        const thirdFacts = record.stand();
        const third = await ask(agent, {});
        expect(third.how).toContain(thirdFacts);
        expect(third.how).toContain(
          `and holds a result for ${firstCount + (later.sentences ?? []).length} of them.`,
        );
        expect(third.sentences?.[0]?.text).toBe(thirdHanded.sentences?.[0]?.text);
      } finally {
        if (reconnect) await other.close();
        await agent.close();
        await core.close();
      }
    },
    120_000,
  );

  // protects=a check_mind_yourself call with again: true while a plain check goes on and holds results, on the AI's connection or a new one, gets every sentence again as it asked, led by what the plain check gave out and holds and that again: true is for when the User asks to check again; a call without again after it carries the plain check on, with its facts and the sentences still to judge in it, and its report goes on in the plain check; a check of every sentence again that a report of it landed in goes on for any call, with its own facts; fails_when=the again call isn't told what the plain check holds or how to carry it on, the call without again goes on with the check of every sentence again or begins a new check, or a call that carries a check of every sentence again on isn't told its facts
  it.each([false, true])(
    "leads a call with again: true during a plain check with what that check holds, and carries the plain check on after it (new connection: %s)",
    async (reconnect) => {
      const { core, agent, launch, mindId } = await library(PIERS);
      const other = reconnect ? await connectLegacyAgent(launch) : agent;
      const stillToJudge = translate("en", "agents.check.stillToJudge");
      const untracked = translate("en", "agents.check.againUntracked");
      const plainRecord = checkRecord();
      try {
        const first = (await page(agent, "check_mind_yourself", { mindId })).given;
        plainRecord.gave(first);
        const handed = (await report(agent, mindId, first)).given;
        plainRecord.landed(first);
        plainRecord.gave(handed);
        const firstCount = (first.sentences ?? []).length;
        const handedCount = (handed.sentences ?? []).length;

        const begun = (await page(other, "check_mind_yourself", { mindId, again: true })).given;
        withinBound(begun);
        expect(begun.sentences?.[0]?.text).toBe(PIERS[0]);
        expect(begun.how).not.toContain(EARLIER);
        expect(begun.how).toContain(
          translate("en", "agents.check.againOverTasks", {
            given: firstCount + handedCount,
            tasks: 2,
            task: handed.task ?? "",
            count: firstCount,
          }),
        );

        const facts = plainRecord.stand();
        const carried = (await page(other, "check_mind_yourself", { mindId })).given;
        withinBound(carried);
        expect(carried.how).toContain(`${facts} ${stillToJudge}`);
        expect(carried.sentences?.[0]?.text).toBe(handed.sentences?.[0]?.text);
        plainRecord.gave(carried);
        const after = (await report(other, mindId, carried)).given;
        expect(after.next ?? "").not.toContain(untracked);
        expect(after.more ?? "").not.toContain("again: true");
        plainRecord.landed(carried);

        const againRecord = checkRecord();
        const fresh = (await page(other, "check_mind_yourself", { mindId, again: true })).given;
        againRecord.gave(fresh);
        expect(fresh.sentences?.[0]?.text).toBe(PIERS[0]);
        const againHanded = (await report(other, mindId, fresh)).given;
        againRecord.landed(fresh);
        againRecord.gave(againHanded);
        const againFacts = againRecord.stand();
        const againLater = (await page(agent, "check_mind_yourself", { mindId, again: true }))
          .given;
        expect(againLater.how).toContain(`${againFacts} ${stillToJudge}`);
        const plainDuring = (await page(other, "check_mind_yourself", { mindId })).given;
        expect(plainDuring.how).toContain(`${againFacts} ${stillToJudge}`);
        expect(plainDuring.more).toContain("again: true");
      } finally {
        if (reconnect) await other.close();
        await agent.close();
        await core.close();
      }
    },
    120_000,
  );

  // protects=the line a call naming a task of this check gets counts, among the results this check holds, only those that still stand: once the User edits sentence 1 and removes sentence 2 after their results landed in a check of what is left, or edits sentence 10 in one of every sentence again, those are not counted, and the edited sentence is given again on the same page; fails_when=the line counts a result whose sentence was edited or removed since, so it tells the AI not to judge again a sentence that same page gives it
  it.each([false, true])(
    "counts only the results that stand once the User edits judged sentences (again: %s)",
    async (again) => {
      const note = PIERS.slice(0, 120);
      const { core, agent, mindId } = await library(note);
      const at = again ? 9 : 0;
      const edited =
        note[at]?.replace(`Pier ${at + 1} handled`, `Pier ${at + 1} still handled`) ?? "";
      const removed = again ? undefined : note[1];
      const every = again ? { again: true } : {};
      try {
        const first = (await page(agent, "check_mind_yourself", { mindId, ...every })).given;
        const handed = (await report(agent, mindId, first)).given;
        const firstTexts = (first.sentences ?? []).map(({ text }) => text);
        expect(firstTexts.length).toBe(34);
        expect((handed.sentences ?? []).length).toBe(70);
        expect(firstTexts).toContain(note[at]);
        if (removed) expect(firstTexts).toContain(removed);

        const client = await connectToMind(core, mindId);
        editMind(client, (blocks) =>
          blocks
            .filter((block) => block.content?.[0]?.text !== removed)
            .map((block) =>
              block.content?.[0]?.text === note[at]
                ? { ...block, content: [{ type: "text", text: edited }] }
                : block,
            ),
        );
        await client.settled();

        const later = (
          await page(agent, "check_mind_yourself", { mindId, ...every, task: handed.task })
        ).given;
        const holds = again ? 33 : 32;
        expect(later.how).toContain(
          handed.task === first.task
            ? translate("en", "agents.check.reportedStand.other", {
                given: 104,
                task: handed.task ?? "",
                count: holds,
              })
            : translate("en", "agents.check.reportedStandTasks", {
                given: 104,
                tasks: 2,
                task: handed.task ?? "",
                count: holds,
              }),
        );
        expect(later.how).toContain(`and holds a result for ${holds} of them.`);
        expect((later.sentences ?? []).map(({ text }) => text)).toContain(edited);
      } finally {
        await agent.close();
        await core.close();
      }
    },
    120_000,
  );

  // protects=a report that names sentences of its task a report of this check already landed, as a late report from another chat of a page redrawn smaller for it, says they were already reported in this check, and keeps "not in this check" for numbers its task never held; fails_when=such sentences are said not to be in this check, or numbers the task never held are said already reported
  it("says sentences a report of this check already landed were already reported", async () => {
    const note = PIERS.slice(0, 120);
    const { core, agent, launch, mindId } = await library(note);
    const other = await connectLegacyAgent(launch);
    try {
      const first = (await page(agent, "check_mind_yourself", { mindId, again: true })).given;
      const handed = (await report(agent, mindId, first)).given;
      const redrawn = (
        await page(other, "check_mind_yourself", { mindId, again: true, task: handed.task })
      ).given;
      const redrawnNumbers = (redrawn.sentences ?? []).map(({ n }) => n);
      expect(redrawn.task).toBe(handed.task);
      expect(redrawnNumbers.length).toBeGreaterThan(1);
      expect(redrawnNumbers.length).toBeLessThan((handed.sentences ?? []).length);
      await report(other, mindId, redrawn);

      const late = (
        await page(agent, "report_check", {
          mindId,
          task: handed.task,
          results: [...notFound(handed), { n: 9999, verdict: "not found" }],
        })
      ).given;
      expect(late.next).toContain(
        `Sentences ${redrawnNumbers.join(", ")} were already reported in this check.`,
      );
      expect(late.next).toContain(
        translate("en", "agents.check.unknownSentence.one", { sentences: "9999" }),
      );
      expect(late.next).not.toContain("are not in this check");
    } finally {
      await other.close();
      await agent.close();
      await core.close();
    }
  }, 120_000);

  // protects=a plain check_mind_yourself call from another chat of the same AI while its check of every sentence again is going on gets the sentences still to judge in that check, and the first chat's reports go on and end that check with counts; fails_when=the plain call begins a new check that drops the one going on, so the first chat's next report is told IncarnaMind keeps no record of it
  it("gives a plain call the rest of a check of every sentence again that is going on", async () => {
    const note = PIERS.slice(0, 120);
    const { core, agent, launch, mindId } = await library(note);
    const other = await connectLegacyAgent(launch);
    const untracked = translate("en", "agents.check.againUntracked");
    try {
      const first = (await page(agent, "check_mind_yourself", { mindId, again: true })).given;
      const handed = (await report(agent, mindId, first)).given;
      expect((handed.sentences ?? []).length).toBeGreaterThan(0);
      const plain = (await page(other, "check_mind_yourself", { mindId })).given;
      const firstTexts = new Set((first.sentences ?? []).map(({ text }) => text));
      expect((plain.sentences ?? []).length).toBeGreaterThan(0);
      for (const { text } of plain.sentences ?? []) expect(firstTexts.has(text)).toBe(false);
      expect(plain.more).toContain("again: true");

      let next = handed;
      while ((next.sentences ?? []).length > 0) {
        next = (await report(agent, mindId, next)).given;
        expect(next.next ?? "").not.toContain(untracked);
      }
      expect(next.counts).toMatchObject({ needLook: note.length });
    } finally {
      await other.close();
      await agent.close();
      await core.close();
    }
  }, 120_000);

  // protects=a check of every sentence again carries on in a new connection of the same AI: the call its line names gives the sentences the last report held, a report of them hands on the rest, and only once every sentence has a result from this check does a report say it is done and give counts; fails_when=the new connection's report ends the check with counts while sentences of it were never given, or its call starts the check over
  it("carries a check of every sentence again on in a new connection, and says it is done only at its end", async () => {
    const note = PIERS.slice(0, 120);
    const { core, agent, launch, mindId } = await library(note);
    const resumed = await connectLegacyAgent(launch);
    try {
      for (
        let next = (await page(agent, "check_mind_yourself", { mindId })).given;
        (next.sentences ?? []).length > 0;
      ) {
        next = (await report(agent, mindId, next)).given;
      }
      const record = checkRecord();
      const first = (await page(agent, "check_mind_yourself", { mindId, again: true })).given;
      record.gave(first);
      const handed = (await report(agent, mindId, first)).given;
      record.landed(first);
      record.gave(handed);
      expect(handed.counts).toBeUndefined();
      expect((handed.sentences ?? []).length).toBeGreaterThan(0);
      expect(handed.more).toContain("again: true");
      await agent.close();

      const judged = [...(first.sentences ?? []), ...(handed.sentences ?? [])].map(
        ({ text }) => text,
      );
      const rest = (await report(resumed, mindId, handed)).given;
      record.landed(handed);
      record.gave(rest);
      expect(rest.counts).toBeUndefined();
      const held = (rest.sentences ?? []).map(({ text }) => text);
      expect(held.length).toBeGreaterThan(0);

      const asked = (
        await page(resumed, "check_mind_yourself", { mindId, again: true, task: rest.task })
      ).given;
      expect(asked.how).toContain(RULES);
      expect(asked.how).toContain(record.stand());
      expect(asked.how).toContain(
        `and holds a result for ${(first.sentences ?? []).length + (handed.sentences ?? []).length} of them.`,
      );
      const askedTexts = (asked.sentences ?? []).map(({ text }) => text);
      expect(askedTexts.length).toBeGreaterThan(0);
      expect(askedTexts).toEqual(held.slice(0, askedTexts.length));

      let next = asked;
      while ((next.sentences ?? []).length > 0) {
        judged.push(...(next.sentences ?? []).map(({ text }) => text));
        next = (await report(resumed, mindId, next)).given;
        if ((next.sentences ?? []).length > 0) expect(next.counts).toBeUndefined();
      }
      expect([...judged].sort()).toEqual([...note].sort());
      expect(next.counts).toMatchObject({ needLook: note.length });
      expect(next.next).toContain(translate("en", "agents.check.counted"));
    } finally {
      await resumed.close();
      await core.close();
    }
  }, 120_000);

  // protects=a report of a page of a check of every sentence again that reaches IncarnaMind after it restarted, which no longer holds the page or the check, is refused saying so and to call check_mind_yourself with again: true, never ended with counts; following that, every sentence is given again; fails_when=the report says the Note changed, ends the check, or gives counts while sentences of the check were never judged
  it("tells a report of a check of every sentence again after a restart to go on with again: true", async () => {
    const note = PIERS.slice(0, 120);
    const { core, dataDir, keychain, model, agent, launch, mindId } = await library(note);
    for (
      let next = (await page(agent, "check_mind_yourself", { mindId })).given;
      (next.sentences ?? []).length > 0;
    ) {
      next = (await report(agent, mindId, next)).given;
    }
    const first = (await page(agent, "check_mind_yourself", { mindId, again: true })).given;
    const handed = (await report(agent, mindId, first)).given;
    expect((handed.sentences ?? []).length).toBeGreaterThan(0);
    await agent.close();
    await core.close();
    const restarted = startCore(dataDir, {
      createChatModel: scriptedModels(model).createChatModel,
      keychain,
      agents: await agentsAdapter(dataDir),
    });
    const resumed = await connectLegacyAgent(launch);
    try {
      const late = await called(resumed, "report_check", {
        mindId,
        task: handed.task,
        results: notFound(handed),
      });
      expect(late.refused).toBe(true);
      expect(late.text).toBe(translate("en", "agents.check.taskUnknown"));

      const judged: string[] = [];
      let next = (await page(resumed, "check_mind_yourself", { mindId, again: true })).given;
      while ((next.sentences ?? []).length > 0) {
        expect(next.counts).toBeUndefined();
        judged.push(...(next.sentences ?? []).map(({ text }) => text));
        next = (await report(resumed, mindId, next)).given;
      }
      expect([...judged].sort()).toEqual([...note].sort());
      expect(next.counts).toMatchObject({ needLook: note.length });
    } finally {
      await resumed.close();
      await restarted.close();
    }
  }, 120_000);

  // protects=a sentence the User edits after it was judged, mid-check, is given again in the same check, and the counts at its end are the page's, the edited sentence's new result among them; fails_when=the check ends with the edited sentence's old result counted, or without giving it again
  it("gives a judged sentence the User edits mid-check again, and counts it as the page does", async () => {
    const note = PIERS.slice(0, 120);
    const { core, agent, mindId } = await library(note);
    const edited = `${note[0]?.replace("Pier 1 handled", "Pier 1 still handled")}`;
    try {
      const first = (await page(agent, "check_mind_yourself", { mindId })).given;
      expect(first.sentences?.[0]?.text).toBe(note[0]);
      const ownViews = (given: Page) =>
        (given.sentences ?? []).map(({ n }) => ({ n, verdict: "own view" }));
      let next = (
        await page(agent, "report_check", { mindId, task: first.task, results: ownViews(first) })
      ).given;
      const client = await connectToMind(core, mindId);
      editMind(client, (blocks) =>
        blocks.map((block) =>
          block.content?.[0]?.text === note[0]
            ? { ...block, content: [{ type: "text", text: edited }] }
            : block,
        ),
      );
      await client.settled();
      const given: string[] = [];
      while ((next.sentences ?? []).length > 0) {
        given.push(...(next.sentences ?? []).map(({ text }) => text));
        next = (
          await page(agent, "report_check", { mindId, task: next.task, results: ownViews(next) })
        ).given;
      }
      expect(given).toContain(edited);
      expect(next.counts).toEqual({
        supported: 0,
        needLook: 0,
        notChecked: 0,
        canBeCited: 0,
        ownViews: note.length,
      });
      const view = await noteCheckView(core, mindId);
      expect(view.button).toMatchObject({ kind: "checked" });
    } finally {
      await agent.close();
      await core.close();
    }
  }, 120_000);

  // protects=the report that ends a check asked for in chat gives the Note's results as its page counts them, all its pages together, and says to tell the User those numbers; fails_when=the last result has no counts, counts only its own page, or a report mid-check carries counts
  it("gives the whole check's counts in the result of the report that ends it", async () => {
    const { core, agent, mindId } = await library(PIERS);
    try {
      const first = await page(agent, "check_mind_yourself", { mindId });
      const firstCount = (first.given.sentences ?? []).length;
      let next = (await report(agent, mindId, first.given)).given;
      expect(next.counts).toBeUndefined();
      let pages = 1;
      while ((next.sentences ?? []).length > 0) {
        next = (
          await page(agent, "report_check", {
            mindId,
            task: next.task,
            results: (next.sentences ?? []).map(({ n }) => ({ n, verdict: "own view" })),
          })
        ).given;
        pages += 1;
        if ((next.sentences ?? []).length > 0) expect(next.counts).toBeUndefined();
      }
      expect(pages).toBeGreaterThanOrEqual(2);
      expect(next.counts).toEqual({
        supported: 0,
        needLook: firstCount,
        notChecked: 0,
        canBeCited: 0,
        ownViews: PIERS.length - firstCount,
      });
      expect(next.next).toContain("Tell the User these numbers, not a count of your own.");
    } finally {
      await agent.close();
      await core.close();
    }
  }, 120_000);

  // protects=a report that leaves a sentence to report again hands no page on, and the next call gives the rules with what is left; fails_when=the report's result hands on sentences beside the ones to report again, or the next call omits the rules
  it("hands no page on after a report that asks for a sentence again, and gives the rules next", async () => {
    const { core, agent, mindId } = await library(PIERS);
    try {
      const first = await page(agent, "check_mind_yourself", { mindId });
      const second = await report(agent, mindId, first.given);
      expect(second.given.how).toBe(RULES_GIVEN);
      const [left, ...rest] = second.given.sentences ?? [];
      if (!left) throw new Error("The second page held no sentence.");
      const partly = await page(agent, "report_check", {
        mindId,
        task: second.given.task,
        results: rest.map((sentence) => ({ n: sentence.n, verdict: "not found" })),
      });
      expect(partly.given.unreported).toEqual([left.n]);
      expect(partly.given.sentences).toBeUndefined();
      expect(partly.given.how).toBeUndefined();
      const next = await page(agent, "check_mind_yourself", { mindId });
      expect(next.given.how).toContain(RULES);
      expect(next.given.sentences?.[0]).toMatchObject({ n: left.n, text: left.text });
    } finally {
      await agent.close();
      await core.close();
    }
  }, 120_000);

  // protects=a report from a connection that was never given the rules in this check, as a second connection, a subagent the AI's app connects on its own or a second agent has, has its next page with the rules; fails_when=such a report's next page carries only the line that the rules were given
  it("gives the rules with the next page to a second connection or a second agent", async () => {
    const { core, agent, launch, mindId, folder } = await library(PIERS);
    const other = await connectLegacyAgent(launch);
    try {
      const first = await page(agent, "check_mind_yourself", { mindId });
      const fromOther = await report(other, mindId, first.given);
      expect(fromOther.given.how).toContain(RULES);
      expect((fromOther.given.sentences ?? []).length).toBeGreaterThan(0);

      const { pairing: codex, launch: codexLaunch } = await core.connectAgent({
        name: "Codex",
        folderIds: [folder.id],
        propose: true,
      });
      const second = await connectLegacyAgent(codexLaunch);
      try {
        await core.askAgent({ pairingId: codex.id, mindId, ask: { kind: "check" } });
        const fromSecond = await report(second, mindId, fromOther.given);
        expect(fromSecond.given.how).toContain(RULES);
        expect((fromSecond.given.sentences ?? []).length).toBeGreaterThan(0);
      } finally {
        await second.close();
      }
    } finally {
      await other.close();
      await agent.close();
      await core.close();
    }
  }, 120_000);

  // protects=a run whose report reaches IncarnaMind after the app restarted mid-check has its next page with the rules; fails_when=the restarted app hands it a page with only the line that the rules were given
  it("gives the rules with the next page after the app restarts mid-check", async () => {
    const { core, dataDir, keychain, model, agent, launch, mindId } = await library(PIERS);
    const first = await page(agent, "check_mind_yourself", { mindId });
    await agent.close();
    await core.close();
    const restarted = startCore(dataDir, {
      createChatModel: scriptedModels(model).createChatModel,
      keychain,
      agents: await agentsAdapter(dataDir),
    });
    const resumed = await connectLegacyAgent(launch);
    try {
      let next = (await report(resumed, mindId, first.given)).given;
      expect(next.marked).toBe(first.given.sentences?.length);
      if ((next.sentences ?? []).length === 0) {
        next = (await page(resumed, "check_mind_yourself", { mindId })).given;
      }
      // The first page the resumed run is given holds the rules.
      expect((next.sentences ?? []).length).toBeGreaterThan(0);
      expect(next.how).toContain(RULES);
    } finally {
      await resumed.close();
      await restarted.close();
    }
  }, 120_000);

  // protects=once more than 30,000 tokens of results have gone to a connection since a check's rules, the next page in a report's result carries them again, and never before; fails_when=a page after the bound has only the line, or one within it the rules
  it("gives the rules again once more than 30,000 tokens of results went out since", async () => {
    const { core, agent, mindId, harbour } = await library(PIERS);
    try {
      const first = await page(agent, "check_mind_yourself", { mindId });
      let since = 0;
      const seen: boolean[] = [];
      for (let next = first.given, step = 0; (next.sentences ?? []).length > 0; step += 1) {
        // Results of other calls count as much as the check's own.
        while (step === 1 && since <= KEPT) {
          since += (await page(agent, "read_passages", { documentId: harbour.id })).tokens;
        }
        const reported = await report(agent, mindId, next);
        const rules = reported.given.how?.includes(RULES) === true;
        if ((reported.given.sentences ?? []).length > 0) {
          expect(rules, `${since} tokens since the rules`).toBe(since > KEPT);
          seen.push(rules);
        }
        since = rules ? 0 : since + reported.tokens;
        next = reported.given;
      }
      expect(seen.slice(0, 2)).toEqual([false, true]);
    } finally {
      await agent.close();
      await core.close();
    }
  }, 180_000);

  // protects=a sentence too long beside the rules but not on a page of its own is given, whether it falls on a page with the rules or one without, and one too long for a page of its own is marked too long either way; fails_when=a sentence is marked too long because its page held the rules, or the rules come with no sentence and no word to call again
  it("splits a Note the same way whether a sentence's page holds the rules", async () => {
    const big = `The quay log for the winter ${"lists every berth and crane hour by day ".repeat(450)}in full`;
    const huge = `The quay log for the year ${"lists every berth and crane hour by day ".repeat(900)}in full`;
    for (const sentences of [
      ["The crane opened in March.", big, huge],
      [big, "The crane opened in March.", huge],
    ]) {
      const { core, agent, mindId } = await library(sentences);
      try {
        const given: string[] = [];
        const said: string[] = [];
        let next = (await page(agent, "check_mind_yourself", { mindId })).given;
        expect(next.how).toContain(RULES);
        for (let calls = 0; calls < 6; calls += 1) {
          withinBound(next);
          said.push(next.more ?? "", next.how ?? "");
          for (const sentence of next.sentences ?? []) given.push(sentence.text);
          if ((next.sentences ?? []).length > 0) {
            next = (await report(agent, mindId, next)).given;
          } else if (next.more?.includes("too long to come with")) {
            expect(next.how).toContain(RULES);
            next = (await page(agent, "check_mind_yourself", { mindId })).given;
            expect(next.how).toBe(RULES_GIVEN);
          } else {
            break;
          }
        }
        expect(given.sort()).toEqual(["The crane opened in March.", big].sort());
        const done = (await page(agent, "check_mind_yourself", { mindId })).given;
        expect(done.sentences).toEqual([]);
        expect(said.some((each) => each.includes("1 sentence was too long"))).toBe(true);
      } finally {
        await agent.close();
        await core.close();
      }
    }
  }, 180_000);
});

describe("a check started in IncarnaMind gives each run its rules once (#3948)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 120_000);

  const LOG = Array.from(
    { length: 120 },
    (_, at) =>
      `Station ${at + 1} logged ${at + 11} high tides in March, ${"with the gauge read at dawn and dusk on the north quay ".repeat(6)}by the keeper.`,
  );
  const LINES = LOG.slice(0, 15);

  // protects=a run's later draws, in its reports' results, say the rules were given, and carry them again once more than 30,000 tokens of results went to it since; fails_when=a later draw says nothing of the rules, or repeats them within the bound, or omits them past it
  it("says the rules were given on later draws, and gives them again past the bound", async () => {
    const draws: { how?: string; since: number }[] = [];
    const run = runner(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      let next = (await page(agent, "check_mind_yourself", { mindId })).given;
      draws.push({ how: next.how, since: 0 });
      let since = 0;
      while ((next.sentences ?? []).length > 0 && next.task) {
        if (draws.length === 2) {
          const documentId = (next.passages as { documentId?: string }[] | undefined)?.[0]
            ?.documentId;
          while (since <= KEPT) {
            since += (await page(agent, "read_passages", { documentId })).tokens;
          }
        }
        const reported = await report(agent, mindId, next);
        next = reported.given;
        if ((next.sentences ?? []).length > 0) draws.push({ how: next.how, since });
        since = next.how?.includes(RULES) ? 0 : since + reported.tokens;
      }
      return { kind: "finished", reply: "" };
    });
    const { core, mindId, ended } = await written(run.adapter, LINES, { log: LOG });
    try {
      await core.checkWithOwnAi(mindId);
      await ended();
      expect(run.runs).toHaveLength(1);
      expect(draws.map(({ how }) => (how?.includes(RULES) ? "rules" : how))).toEqual([
        "rules",
        RULES_GIVEN,
        "rules",
      ]);
      expect(draws[2]?.since).toBeGreaterThan(KEPT);
    } finally {
      await core.close();
    }
  }, 180_000);

  // protects=a run whose Note's scope gains a Document read in part after its first draw is given, on the next page its report hands on, which Documents were read in part and the rules that say a part can't speak for the whole; fails_when=the report's next page has no notRead, or says the rules were given when the rules sent held nothing of parts not read
  it("tells a run of a Document read in part since its rules came, on the page its report hands on", async () => {
    let addLedger: () => Promise<void> = async () => undefined;
    const pages: Page[] = [];
    const run = runner(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const first = (await page(agent, "check_mind_yourself", { mindId })).given;
      pages.push(first);
      await addLedger();
      pages.push((await report(agent, mindId, first)).given);
      return { kind: "finished", reply: "" };
    });
    const { core, mindId, ended } = await written(run.adapter, LINES, { log: LOG });
    addLedger = async () => {
      const folderId = (await core.listMinds()).find((each) => each.id === mindId)?.folderId;
      const rows = [
        "Item,Amount",
        ...Array.from({ length: 20_050 }, (_, at) => `Row ${at + 1},${at + 1}`),
      ];
      const [ledger] = await addAndProcess(core, [
        await writeSourceFile(await createSourceFolder(), "HugeLedger.csv", rows.join("\n")),
      ]);
      if (!ledger || !folderId) throw new Error("The ledger wasn't added.");
      await core.assignDocumentGroup(ledger.id, folderId);
    };
    try {
      await core.checkWithOwnAi(mindId);
      await ended();
      const [first, next] = pages;
      expect(first?.notRead).toBeUndefined();
      expect(first?.how).not.toContain("notRead");
      expect((next?.sentences ?? []).length).toBeGreaterThan(0);
      expect(next?.notRead).toContain('"HugeLedger"');
      expect(next?.how).toContain(RULES);
      expect(next?.how).toContain("notRead");
    } finally {
      await core.close();
    }
  }, 180_000);

  // protects=a run's first sentence too long beside the rules but not on a page of its own is given on the next call, never marked too long; fails_when=it is marked too long because its draw held the rules, or the rules come with no word to call again
  it("gives the rules alone, then a sentence too long beside them", async () => {
    const big = `Station 1 logged 11 high tides in March, ${"with the gauge read at dawn and dusk on the north quay ".repeat(330)}by the keeper`;
    const steps: { how?: string; sentences: string[]; more?: string }[] = [];
    const run = runner(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      let next = (await page(agent, "check_mind_yourself", { mindId })).given;
      for (let calls = 0; calls < 8; calls += 1) {
        withinBound(next);
        steps.push({
          how: next.how,
          sentences: (next.sentences ?? []).map((each) => each.text),
          more: next.more,
        });
        if ((next.sentences ?? []).length > 0 && next.task) {
          next = (await report(agent, mindId, next)).given;
        } else if (next.more?.includes("too long to come with")) {
          next = (await page(agent, "check_mind_yourself", { mindId })).given;
        } else {
          break;
        }
      }
      return { kind: "finished", reply: "" };
    });
    const { core, mindId, ended, marks } = await written(
      run.adapter,
      [big, "Station 2 logged 12 high tides in March."],
      { log: LOG },
    );
    try {
      await core.checkWithOwnAi(mindId);
      await ended();
      expect(steps[0]).toMatchObject({ sentences: [] });
      expect(steps[0]?.how).toContain(RULES);
      expect(steps[0]?.more).toContain("too long to come with");
      expect(steps[1]?.how).toBe(RULES_GIVEN);
      expect(steps[1]?.sentences[0]).toBe(big);
      expect((await marks()).map(([, state]) => state)).not.toContain("too-long");
    } finally {
      await core.close();
    }
  }, 180_000);
});
