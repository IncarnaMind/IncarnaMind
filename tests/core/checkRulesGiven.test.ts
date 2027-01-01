/**
 * A check's rules come with every page of its sentences (#3948), so that a model whose app dropped
 * earlier results unseen still has them; a page in a report's result says they are the same as
 * the ones this connection was given. Only a sentence too long to come beside them has its page
 * after them alone, saying they were given and how to have them again. A page the AI asked for in
 * chat comes in the result of the report before it, with the sentences the report left to report
 * again first, and a sentence is too long, or not, the same way whether its page holds the rules.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { RULES_GIVEN } from "../../src/core/agents/ownCheck";
import * as resultBound from "../../src/core/agents/resultBound";
import { RESULT_BYTES, RESULT_TOKENS, resultSize } from "../../src/core/agents/resultBound";
import { estimateTokens } from "../../src/core/answers/context";
import { translate } from "../../src/shared/i18n";
import {
  agentsAdapter,
  buildAgentShim,
  connectLegacyAgent,
  startAgentsCore,
} from "../helpers/agents";
import { checkingModel, numberRuns } from "../helpers/checks";
import { createMemoryKeychain, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind, removeCreatedTitle } from "../helpers/mindClient";
import { editMind, heading, takeResultOff } from "../helpers/minds";
import { scriptedModels } from "../helpers/models";
import { noteCheckView } from "../helpers/noteCheckView";
import {
  type Agent,
  called,
  type Given,
  pagedRulesRunner,
  runner,
  written,
} from "../helpers/ownRunShared";

const RULES = "Judge every sentence below by these rules";
const REPEATED = translate("en", "agents.check.rulesRepeated");

/** A page of a check as the agent reads it, from `check_mind_yourself` or a report's result. */
interface Page extends Given {
  how?: string;
  more?: string;
  documentId?: string;
  counts?: Record<string, number>;
  toLook?: { n: number; words: string; result: string }[];
  toLookMore?: number;
  notRead?: string;
}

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
  await removeCreatedTitle(core, mindId, "Harbour notes");
  return { core, dataDir, keychain, model, folder, pairing, launch, agent, mindId, harbour };
}

/** What the agent is given by one call. */
async function page(agent: Agent, name: string, args: Record<string, unknown>) {
  const call = await called(agent, name, args);
  expect(call.refused, call.text).toBe(false);
  return { given: call.given as Page };
}

/** Every sentence of `given` reported not found, which needs no Citation. */
const notFound = (given: Page) =>
  (given.sentences ?? []).map((sentence) => ({ n: sentence.n, verdict: "not found" }));

const report = (agent: Agent, mindId: string, given: Page) =>
  page(agent, "report_check", { mindId, task: given.task, results: notFound(given) });

const HOLDS = "IncarnaMind holds";
const STANDS = translate("en", "agents.check.countedStands");

/** What a page of a check says it holds: the next of the check's `total` sentences, by number. */
const nextLine = (given: Page, total: number) => {
  const numbers = (given.sentences ?? []).map(({ n }) => n);
  return translate(
    "en",
    numbers.length === 1 ? "agents.check.nextOfCheck.one" : "agents.check.nextOfCheck.other",
    { count: numbers.length, total, numbers: numberRuns(numbers), task: given.task ?? "" },
  );
};

/**
 * What one check gave out, under which tasks, the last given last, and which of its sentences a
 * report landed, as a test saw them: what its facts must say it holds.
 */
function checkRecord() {
  const tasks = new Map<string, Map<string, number>>();
  const landed = new Set<string>();
  return {
    gave(given: Page) {
      if (!given.task || (given.sentences ?? []).length === 0) return;
      const of = tasks.get(given.task) ?? new Map<string, number>();
      for (const { n, text } of given.sentences ?? []) of.set(text, n);
      tasks.delete(given.task);
      tasks.set(given.task, of);
    },
    landed(given: Page) {
      for (const { text } of given.sentences ?? []) landed.add(text);
    },
    stand() {
      const lastGiven = new Map<string, { task: string; n: number }>();
      for (const [task, texts] of tasks) {
        for (const [text, n] of texts) lastGiven.set(text, { task, n });
      }
      const byTask = new Map<string, number[]>();
      for (const text of landed) {
        const at = lastGiven.get(text);
        if (at) byTask.set(at.task, [...(byTask.get(at.task) ?? []), at.n]);
      }
      const count = [...byTask.values()].reduce((sum, numbers) => sum + numbers.length, 0);
      const sentences = [...tasks.keys()]
        .flatMap((task) => {
          const numbers = byTask.get(task);
          return numbers
            ? [translate("en", "agents.check.holdsOfTask", { numbers: numberRuns(numbers), task })]
            : [];
        })
        .join("; ");
      const one = count === 1;
      return `${translate("en", one ? "agents.check.holds.one" : "agents.check.holds.other", {
        count,
        sentences,
      })} ${translate("en", one ? "agents.check.holdsGiven.one" : "agents.check.holdsGiven.other")}`;
    },
  };
}

const withinBound = (given: Page) => {
  const size = resultSize(given);
  expect(size.tokens).toBeLessThanOrEqual(RESULT_TOKENS);
  expect(size.bytes).toBeLessThanOrEqual(RESULT_BYTES);
};

const PIERS = Array.from({ length: 220 }, (_, at) => longSentence(at + 1));

describe("a check asked for in chat gives its rules with every page (#3948)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 120_000);

  it("does not count a heading set aside as a held result", async () => {
    const { core, agent, mindId } = await library([longSentence(1), longSentence(2)]);
    try {
      const client = await connectToMind(core, mindId);
      editMind(client, (blocks) => [heading(1, "Background"), ...blocks]);
      await client.settled();
      const first = (await page(agent, "check_mind_yourself", { mindId })).given;
      const title = first.sentences?.find((sentence) => sentence.text === "Background");
      if (!title) throw new Error("Missing heading");
      const after = (
        await page(agent, "report_check", {
          mindId,
          task: first.task,
          results: [{ n: title.n, verdict: "nothing to check" }],
        })
      ).given;
      expect(after.next ?? "").not.toContain("holds 1 result");
    } finally {
      await agent.close();
      await core.close();
    }
  });

  // protects=a check asked for in chat hands its next page in the report's result, with the rules, first saying they are the same as before, until every sentence has a result, each page within the bound; fails_when=a report's result holds no next page, or a page in it comes without the rules, or without the line that they are the same
  it("hands each next page on in the report's result, with the rules and the line that they are the same", async () => {
    const { core, agent, mindId } = await library(PIERS);
    try {
      const first = await page(agent, "check_mind_yourself", { mindId });
      expect(first.given.how).toContain(RULES);
      expect(first.given.more).toContain(
        "report these with report_check, whose result gives the next",
      );
      expect(first.given.how).not.toContain(REPEATED);
      const given = new Set<string>();
      for (let next = first.given; (next.sentences ?? []).length > 0; ) {
        for (const sentence of next.sentences ?? []) {
          expect(given.has(sentence.text)).toBe(false);
          given.add(sentence.text);
        }
        const reported = await report(agent, mindId, next);
        withinBound(reported.given);
        if ((reported.given.sentences ?? []).length > 0) {
          expect(reported.given.how?.startsWith(`${REPEATED}\n`)).toBe(true);
          expect(reported.given.how).toContain(RULES);
        } else {
          expect(reported.given.how).toBeUndefined();
        }
        next = reported.given;
      }
      expect(given.size).toBe(PIERS.length);
    } finally {
      await agent.close();
      await core.close();
    }
  }, 120_000);

  // protects=a report whose result hands on the check's next page leads its next with what IncarnaMind holds, by the numbers of the task that gave each, that it gave those sentences out in full in results the AI's program may have cleared from view, that they stand, and which of the check's sentences the page holds under its own task, on page 1 of 2 and on pages 1 and 2 of 3; fails_when=such a result has next null, or names other numbers, another task or another total
  it.each([
    [50, 2],
    [80, 3],
  ])(
    "leads a report's result that hands on a page with what the check holds (%i sentences, %i pages)",
    async (size, pages) => {
      const note = PIERS.slice(0, size);
      const { core, agent, mindId } = await library(note);
      const record = checkRecord();
      try {
        const first = (await page(agent, "check_mind_yourself", { mindId })).given;
        record.gave(first);
        let given = first;
        let given1 = 0;
        let count = 1;
        for (;;) {
          const handed = (await report(agent, mindId, given)).given;
          record.landed(given);
          if ((handed.sentences ?? []).length === 0) {
            expect(handed.counts).toMatchObject({ needLook: size });
            break;
          }
          count += 1;
          record.gave(handed);
          const shown = (handed.sentences ?? []).length;
          expect(handed.next?.startsWith(`${record.stand()} ${nextLine(handed, size)}`)).toBe(true);
          expect(handed.next).toContain(
            `Below are the next ${shown} of this check’s ${size} sentences, numbered 1–${shown} under their own task ${handed.task}.`,
          );
          if (count === 2) {
            given1 = (first.sentences ?? []).length;
            expect(handed.next).toContain(
              `IncarnaMind holds ${given1} results of this check, for sentences 1–${given1} of task ${first.task}. IncarnaMind gave out those sentences in full in earlier results of this check, which your program may since have cleared from view.`,
            );
          } else {
            const given2 = (given.sentences ?? []).length;
            expect(handed.next).toContain(
              `IncarnaMind holds ${given1 + given2} results of this check, for sentences 1–${given1} of task ${first.task}; 1–${given2} of task ${given.task}.`,
            );
          }
          given = handed;
        }
        expect(count).toBe(pages);
      } finally {
        await agent.close();
        await core.close();
      }
    },
    120_000,
  );

  // protects=in a check of every sentence again, a page handed on in a report's result comes with the rules and says in its count of what remains to call with again: true, and that call gives the rules with the held sentences; fails_when=the count leaves out again: true, so the call would start a check of the rest instead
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
      expect(second.given.how).toContain(RULES);
      expect(second.given.more).toContain("again: true");
      const held = (second.given.sentences ?? []).map(({ text }) => text);
      expect(held.length).toBeGreaterThan(0);
      const again = await page(agent, "check_mind_yourself", { mindId, again: true });
      expect(again.given.how).toContain(RULES);
      const shown = (again.given.sentences ?? []).map(({ text }) => text);
      expect(shown.length).toBeGreaterThan(0);
      // The call's page may hold more than the report's: a report's result has more beside it.
      const both = Math.min(shown.length, held.length);
      expect(shown.slice(0, both)).toEqual(held.slice(0, both));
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
      expect(second.given.how).toContain(RULES);
      const held = (second.given.sentences ?? []).map(({ n, text }) => ({ n, text }));
      expect(held.length).toBeGreaterThan(0);
      const again = await page(agent, "check_mind_yourself", { mindId });
      expect(again.given.how).toContain(RULES);
      const shown = (again.given.sentences ?? []).map(({ n, text }) => ({ n, text }));
      expect(shown.length).toBeGreaterThan(0);
      // The call's page may hold more than the report's: a report's result has more beside it.
      const both = Math.min(shown.length, held.length);
      expect(shown.slice(0, both)).toEqual(held.slice(0, both));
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
        expect(first.how).not.toContain(HOLDS);
        const before = await ask(agent, { task: first.task });
        expect(before.how).not.toContain(HOLDS);
        const handed = await tell(agent, first);
        const firstCount = (first.sentences ?? []).length;

        const facts = record.stand();
        const plain = await ask(other, {});
        expect(plain.how).toContain(`${facts} ${nextLine(plain, PIERS.length)}`);
        expect(plain.how).toContain(
          `IncarnaMind holds ${firstCount} results of this check, for sentences 1–${firstCount} of task ${first.task}.`,
        );
        expect(plain.sentences?.[0]?.text).toBe(handed.sentences?.[0]?.text);

        const named = record.stand();
        const later = await ask(other, { task: handed.task });
        expect(later.how).toContain(`${named} ${nextLine(later, PIERS.length)}`);
        const thirdHanded = await tell(other, later);
        const thirdFacts = record.stand();
        const third = await ask(agent, {});
        expect(third.how).toContain(thirdFacts);
        expect(third.how).toContain(
          `IncarnaMind holds ${firstCount + (later.sentences ?? []).length} results of this check,`,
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
        expect(begun.how).not.toContain(HOLDS);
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
        expect(carried.how).toContain(`${facts} ${nextLine(carried, PIERS.length)}`);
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
        expect(againLater.how).toContain(`${againFacts} ${nextLine(againLater, PIERS.length)}`);
        const plainDuring = (await page(other, "check_mind_yourself", { mindId })).given;
        expect(plainDuring.how).toContain(`${againFacts} ${nextLine(plainDuring, PIERS.length)}`);
        expect(plainDuring.more).toContain("again: true");
      } finally {
        if (reconnect) await other.close();
        await agent.close();
        await core.close();
      }
    },
    120_000,
  );

  // protects=a report of a plain check's page after a call with again: true began a check of every sentence again over it, before anything landed in that, lands in the plain check without carrying it on: its result hands on the page of the check of every sentence again, with that check's facts, and a plain call after it carries the plain check on with every result it holds; fails_when=the report's result hands a page of the plain check, its results aren't counted in the plain check, or the plain call after it doesn't carry the plain check on
  it("hands on the check of every sentence again after a report of a plain page, and carries the plain check on only on a plain call", async () => {
    const { core, agent, mindId } = await library(PIERS);
    const plainRecord = checkRecord();
    try {
      const first = (await page(agent, "check_mind_yourself", { mindId })).given;
      plainRecord.gave(first);
      const handed = (await report(agent, mindId, first)).given;
      plainRecord.landed(first);
      plainRecord.gave(handed);
      const begun = (await page(agent, "check_mind_yourself", { mindId, again: true })).given;
      expect(begun.sentences?.[0]?.text).toBe(PIERS[0]);

      const after = (await report(agent, mindId, handed)).given;
      expect(after.marked).toBe((handed.sentences ?? []).length);
      plainRecord.landed(handed);
      expect(after.sentences?.[0]?.text).toBe(PIERS[0]);
      expect(after.next).toBe(nextLine(after, PIERS.length));
      expect(after.more ?? "").toContain("again: true");

      const carried = (await page(agent, "check_mind_yourself", { mindId })).given;
      expect(carried.how).toContain(plainRecord.stand());
      const plainGiven = (first.sentences ?? []).length + (handed.sentences ?? []).length;
      expect(carried.sentences?.[0]?.text).toBe(PIERS[plainGiven]);
    } finally {
      await agent.close();
      await core.close();
    }
  }, 120_000);

  // protects=sheetsFrom on a Note that is no workbook, as a model paging its sentences sends it, is refused saying it is only for a workbook's sheet parts and that the sentences come without it; fails_when=the refusal speaks of a workbook task the AI was never given, or doesn't say how the sentences come
  it("refuses sheetsFrom on a Note that is no workbook, saying the sentences come without it", async () => {
    const { core, agent, mindId } = await library(PIERS.slice(0, 40));
    try {
      const first = (await page(agent, "check_mind_yourself", { mindId })).given;
      for (const args of [
        { task: first.task, sheetsFrom: 34 },
        { again: true, sheetsFrom: 34 },
      ]) {
        const refused = await called(agent, "check_mind_yourself", { mindId, ...args });
        expect(refused.refused).toBe(true);
        expect(refused.text).toContain(translate("en", "agents.check.sheetsFromNotWorkbook"));
      }
    } finally {
      await agent.close();
      await core.close();
    }
  }, 120_000);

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
        const size = firstTexts.length;
        expect(size).toBeGreaterThan(at + 1);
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
        expect(later.how).toContain(
          again
            ? `IncarnaMind holds ${size - 1} results of this check, for sentences 1–9, 11–${size} of task ${first.task}.`
            : `IncarnaMind holds ${size - 2} results of this check, for sentences 3–${size} of task ${first.task}.`,
        );
        expect(later.how).toContain(nextLine(later, note.length - (removed ? 1 : 0)));
        expect((later.sentences ?? []).map(({ text }) => text)).toContain(edited);
      } finally {
        await agent.close();
        await core.close();
      }
    },
    120_000,
  );

  // protects=a report of a page whose task a late report's reply drew again shorter says the sentences left off the latest page are no longer on it, not that they are outside the check, and a later page gives them again; fails_when=they are said not to be in this check or already reported, or the next page leaves them out
  it("says sentences left off a task's latest page aren't on it, and gives them again", async () => {
    const note = PIERS.slice(0, 120);
    const { core, agent, launch, mindId } = await library(note);
    const other = await connectLegacyAgent(launch);
    try {
      const first = (await page(agent, "check_mind_yourself", { mindId, again: true })).given;
      const handed = (await report(agent, mindId, first)).given;
      // A late report of the first page, naming numbers no page gave, is answered with a page of
      // the same task that its longer lead leaves shorter.
      const noPageGave = Array.from({ length: 130 }, (_, at) => ({
        n: 9001 + at * 2,
        verdict: "not found",
      }));
      const redrawn = (
        await page(other, "report_check", {
          mindId,
          task: first.task,
          results: [...notFound(first), ...noPageGave],
        })
      ).given;
      expect(redrawn.task).toBe(handed.task);
      const onLatest = new Set((redrawn.sentences ?? []).map(({ n }) => n));
      const leftOff = (handed.sentences ?? []).filter(({ n }) => !onLatest.has(n));
      expect(leftOff.length).toBeGreaterThan(1);

      const late = (await report(agent, mindId, handed)).given;
      expect(late.next).toContain(
        translate("en", "agents.check.offLatestPage", {
          sentences: numberRuns(leftOff.map(({ n }) => n)),
        }),
      );
      expect(late.next).not.toContain("not in this check");
      expect(late.next).not.toContain("already reported");
      expect((late.sentences ?? []).map(({ text }) => text)).toEqual(
        expect.arrayContaining(leftOff.map(({ text }) => text)),
      );
    } finally {
      await other.close();
      await agent.close();
      await core.close();
    }
  }, 120_000);

  // protects=a late report of a page of a check of every sentence again that ended, after the User took its results off and a plain check landed new ones, says those sentences were already reported in this check; fails_when=they are said not to be in this check
  it("says a pass's sentences were already reported after a later check landed new results", async () => {
    const note = PIERS.slice(0, 60);
    const { core, agent, mindId } = await library(note);
    try {
      const first = (await page(agent, "check_mind_yourself", { mindId, again: true })).given;
      let given = (await report(agent, mindId, first)).given;
      while ((given.sentences ?? []).length > 0) given = (await report(agent, mindId, given)).given;
      expect(given.counts).toBeDefined();
      const client = await connectToMind(core, mindId);
      for (const { text } of first.sentences ?? []) await takeResultOff(client, text);
      given = (await page(agent, "check_mind_yourself", { mindId })).given;
      while ((given.sentences ?? []).length > 0) given = (await report(agent, mindId, given)).given;

      const late = (await report(agent, mindId, first)).given;
      expect(late.next).toContain(
        translate("en", "agents.check.alreadyReported", {
          sentences: numberRuns((first.sentences ?? []).map(({ n }) => n)),
        }),
      );
      expect(late.next).not.toContain("not in this check");
    } finally {
      await agent.close();
      await core.close();
    }
  }, 120_000);

  // protects=the facts a chat check's page leads with count a result only while its sentence is in the Note as it was judged: a sentence found nothing to check that the User then deletes, or edits, is no longer counted, nor among the check's sentences; fails_when=either sentence is still counted as holding this check's result, or the check's sentences are more than the Note holds
  it("stops counting a sentence found nothing to check once the User deletes or edits it", async () => {
    const note = PIERS.slice(0, 80);
    const { core, agent, mindId } = await library(note);
    try {
      const first = (await page(agent, "check_mind_yourself", { mindId })).given;
      const [gone, edited, ...rest] = first.sentences ?? [];
      if (!gone || !edited || rest.length === 0) throw new Error("The first page is short.");
      const handed = (
        await page(agent, "report_check", {
          mindId,
          task: first.task,
          results: [
            { n: gone.n, verdict: "nothing to check" },
            { n: edited.n, verdict: "nothing to check" },
            ...rest.map(({ n }) => ({ n, verdict: "not found" })),
          ],
        })
      ).given;
      const client = await connectToMind(core, mindId);
      editMind(client, (blocks) =>
        blocks.flatMap((block) => {
          const text = block.content?.[0]?.text;
          if (text === gone.text) return [];
          return text === edited.text
            ? [
                {
                  ...block,
                  content: [
                    { type: "text", text: edited.text.replace("handled", "still handled") },
                  ],
                },
              ]
            : [block];
        }),
      );
      await client.settled();
      const next = (await report(agent, mindId, handed)).given;
      const handedNumbers = (handed.sentences ?? []).map(({ n }) => n);
      expect(next.next).toContain(
        translate("en", "agents.check.holds.other", {
          count: rest.length + handedNumbers.length,
          sentences: [
            translate("en", "agents.check.holdsOfTask", {
              numbers: numberRuns(rest.map(({ n }) => n)),
              task: first.task ?? "",
            }),
            translate("en", "agents.check.holdsOfTask", {
              numbers: numberRuns(handedNumbers),
              task: handed.task ?? "",
            }),
          ].join("; "),
        }),
      );
      expect(next.next).toContain(nextLine(next, note.length - 1));
    } finally {
      await agent.close();
      await core.close();
    }
  }, 120_000);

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
      const handedNumbers = new Set((handed.sentences ?? []).map(({ n }) => n));
      const reportedAgain = redrawnNumbers.filter((n) => handedNumbers.has(n));
      expect(reportedAgain.length).toBeGreaterThan(1);
      await report(other, mindId, redrawn);

      const late = (
        await page(agent, "report_check", {
          mindId,
          task: handed.task,
          results: [...notFound(handed), { n: 9999, verdict: "not found" }],
        })
      ).given;
      expect(late.next).toContain(
        `Sentences ${numberRuns(reportedAgain)} were already reported in this check.`,
      );
      expect(late.next).toContain(
        translate("en", "agents.check.unknownSentence.one", { sentences: "9999" }),
      );
      expect(late.next).not.toContain("are not in this check");
      expect(late.next?.startsWith(HOLDS)).toBe(true);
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
        `IncarnaMind holds ${(first.sentences ?? []).length + (handed.sentences ?? []).length} results of this check,`,
      );
      const askedTexts = (asked.sentences ?? []).map(({ text }) => text);
      expect(askedTexts.length).toBeGreaterThan(0);
      // The call's page may hold more than the report's: a report's result has more beside it.
      const both = Math.min(askedTexts.length, held.length);
      expect(askedTexts.slice(0, both)).toEqual(held.slice(0, both));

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
        ownViews: note.length,
      });
      const view = await noteCheckView(core, mindId);
      expect(view.button).toMatchObject({ kind: "checked" });
    } finally {
      await agent.close();
      await core.close();
    }
  }, 120_000);

  // protects=the report that ends a check asked for in chat gives the Note's results as its page counts them, all its pages together, says to tell the User those numbers, that every result of its earlier pages stands as much as its last, and names the first 20 sentences that need a look across the whole Note and how many more; fails_when=the last result has no counts, counts only its own page, lists only its own page's sentences, leaves out that the earlier pages' results stand, or a report mid-check carries counts
  it("gives the whole check's counts, and what needs a look, in the result of the report that ends it", async () => {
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
        needLook: firstCount,
        ownViews: PIERS.length - firstCount,
      });
      expect(next.next).toContain("Tell the User these numbers, not a count of your own.");
      expect(next.next).toContain(STANDS);
      // The first page's sentences were reported not found: the last page's, own views, need none.
      expect(firstCount).toBeGreaterThan(20);
      expect(next.toLook?.map(({ n, result }) => [n, result])).toEqual(
        Array.from({ length: 20 }, (_, at) => [at + 1, "not-found"]),
      );
      for (const { n, words } of next.toLook ?? []) {
        expect(words.endsWith("…")).toBe(true);
        expect(words.length).toBeLessThan(60);
        expect(PIERS[n - 1]?.startsWith(words.slice(0, -1))).toBe(true);
      }
      expect(next.toLookMore).toBe(firstCount - 20);
    } finally {
      await agent.close();
      await core.close();
    }
  }, 120_000);

  // protects=a check of one page ends with the sentences that need a look, whole when short, and no word of earlier pages; fails_when=the list is missing, cuts a short sentence, counts more than it lists, or the result speaks of earlier pages it never gave
  it("names what needs a look when a check of one page ends, and no earlier pages", async () => {
    const quays = ["Quay 1 opened in 1901.", "Quay 2 opened in 1902.", "Quay 3 opened in 1903."];
    const { core, agent, mindId } = await library(quays);
    try {
      const first = (await page(agent, "check_mind_yourself", { mindId })).given;
      const done = (
        await page(agent, "report_check", {
          mindId,
          task: first.task,
          results: (first.sentences ?? []).map(({ n, text }) => ({
            n,
            verdict: text === quays[1] ? "own view" : "not found",
          })),
        })
      ).given;
      expect(done.counts).toMatchObject({ needLook: 2, ownViews: 1 });
      expect(done.toLook).toEqual([
        { n: 1, words: quays[0], result: "not-found" },
        { n: 3, words: quays[2], result: "not-found" },
      ]);
      expect(done.toLookMore).toBeUndefined();
      expect(done.next).toBe(translate("en", "agents.check.counted"));
    } finally {
      await agent.close();
      await core.close();
    }
  }, 120_000);

  // protects=a report that leaves a sentence out, or gives a supported result IncarnaMind can't confirm, hands the next page on with those sentences first, before one the User edited earlier in the Note, the page's first line naming them by their numbers on it and why, then the rules; a report that leaves them out again gets them first again, and once they are reported the page goes on with the rest; fails_when=the report's result hands no page, buries the sentences among the rest or doesn't name them, or a sentence left out twice is dropped
  it("hands the next page on after a report that leaves sentences to report again, those first and named", async () => {
    const { core, agent, mindId } = await library(PIERS);
    const redoLines = (unreported: number, unconfirmed: number) =>
      [
        translate("en", "agents.check.redoUnreported.one", { sentences: String(unreported) }),
        translate("en", "agents.check.redoUnconfirmed.one", { sentences: String(unconfirmed) }),
      ].join("\n");
    const reportAgain = translate("en", "agents.check.reportAgain");
    try {
      const first = await page(agent, "check_mind_yourself", { mindId });
      const second = (await report(agent, mindId, first.given)).given;
      const [left, unsure, ...rest] = second.sentences ?? [];
      if (!left || !unsure || rest.length === 0) throw new Error("The second page was too short.");
      const edited = PIERS[0]?.replace("Pier 1 handled", "Pier 1 still handled") ?? "";
      const client = await connectToMind(core, mindId);
      editMind(client, (blocks) =>
        blocks.map((block) =>
          block.content?.[0]?.text === PIERS[0]
            ? { ...block, content: [{ type: "text", text: edited }] }
            : block,
        ),
      );
      await client.settled();
      const partly = (
        await page(agent, "report_check", {
          mindId,
          task: second.task,
          results: [
            { n: unsure.n, verdict: "supported", cites: [] },
            ...rest.map((sentence) => ({ n: sentence.n, verdict: "not found" })),
          ],
        })
      ).given;
      withinBound(partly);
      expect(partly.unreported).toEqual([left.n]);
      expect(partly.unconfirmed).toEqual([unsure.n]);
      expect(partly.next ?? "").not.toContain(reportAgain);
      const [firstAgain, secondAgain, thirdAgain] = partly.sentences ?? [];
      expect([firstAgain?.text, secondAgain?.text, thirdAgain?.text]).toEqual([
        left.text,
        unsure.text,
        edited,
      ]);
      if (!firstAgain || !secondAgain) throw new Error("The page held too few sentences.");
      expect(
        partly.how?.startsWith(`${redoLines(firstAgain.n, secondAgain.n)}\n${REPEATED}\n`),
      ).toBe(true);
      expect(partly.how).toContain(RULES);

      const after = (partly.sentences ?? []).slice(2);
      const leftOutAgain = (
        await page(agent, "report_check", {
          mindId,
          task: partly.task,
          results: after.map((sentence) => ({ n: sentence.n, verdict: "not found" })),
        })
      ).given;
      expect(leftOutAgain.unreported).toEqual([firstAgain.n, secondAgain.n]);
      const [thirdLeft, thirdUnsure] = leftOutAgain.sentences ?? [];
      expect([thirdLeft?.text, thirdUnsure?.text]).toEqual([left.text, unsure.text]);
      expect(leftOutAgain.how).toContain(
        translate("en", "agents.check.redoUnreported.other", {
          sentences: `${thirdLeft?.n}, ${thirdUnsure?.n}`,
        }),
      );

      const reported = (await report(agent, mindId, leftOutAgain)).given;
      expect(reported.unreported).toEqual([]);
      expect(reported.how?.startsWith(`${REPEATED}\n`)).toBe(true);
      const texts = (reported.sentences ?? []).map(({ text }) => text);
      expect(texts).not.toContain(left.text);
      expect(texts).not.toContain(unsure.text);
    } finally {
      await agent.close();
      await core.close();
    }
  }, 120_000);

  // protects=a report from a connection that was never given the rules in this check, as a second connection, a subagent the AI's app connects on its own or a second agent has, has its next page with the rules, never told they are the same as before; fails_when=such a report's next page says the rules are the same as ones it was never given
  it("gives the rules with the next page to a second connection or a second agent, as new", async () => {
    const { core, agent, launch, mindId, folder } = await library(PIERS);
    const other = await connectLegacyAgent(launch);
    try {
      const first = await page(agent, "check_mind_yourself", { mindId });
      const fromOther = await report(other, mindId, first.given);
      expect(fromOther.given.how).toContain(RULES);
      expect(fromOther.given.how).not.toContain(REPEATED);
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
        expect(fromSecond.given.how).not.toContain(REPEATED);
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

  // protects=the results a check holds are counted by task, not named one by one, once naming them would take more than a page has room for beside the rules: such a page keeps the rules whole, says truly how many results each task holds, and gives sentences within the bound; fails_when=the page's rules are cut, a count is wrong, or no sentence comes beside them
  it("counts the results a check holds by task once naming them would crowd out the rules", async () => {
    const note = Array.from(
      { length: 2_000 },
      (_, at) => `Pier ${at + 1} handled ${at * 7 + 3} ships.`,
    );
    const { core, agent, launch, mindId } = await library(note);
    const bound = vi.spyOn(resultBound, "resultBoundFor");
    try {
      const first = (await page(agent, "check_mind_yourself", { mindId })).given;
      const rules = first.how ?? "";
      expect(rules.startsWith(RULES)).toBe(true);
      const held = new Map<string, number[]>();
      const named = () =>
        [...held]
          .map(([task, numbers]) =>
            translate("en", "agents.check.holdsOfTask", { numbers: numberRuns(numbers), task }),
          )
          .join("; ");
      let next = first;
      // Every other sentence of each page reported, so what the check holds runs in short pieces.
      while (named().length < 6_000) {
        const odd = (next.sentences ?? []).flatMap(({ n }) =>
          n % 2 === 1 ? [{ n, verdict: "not found" }] : [],
        );
        expect(odd.length).toBeGreaterThan(0);
        const result = (
          await page(agent, "report_check", { mindId, task: next.task, results: odd })
        ).given;
        expect(result.marked).toBe(odd.length);
        held.set(
          next.task ?? "",
          odd.map(({ n }) => n),
        );
        next =
          (result.sentences ?? []).length > 0
            ? result
            : (await page(agent, "check_mind_yourself", { mindId })).given;
      }
      const count = [...held.values()].reduce((sum, numbers) => sum + numbers.length, 0);
      const counted = translate("en", "agents.check.holdsCounted", {
        count,
        sentences: [...held]
          .map(([task, numbers]) =>
            translate(
              "en",
              numbers.length === 1
                ? "agents.check.holdsCountOfTask.one"
                : "agents.check.holdsCountOfTask.other",
              { count: numbers.length, task },
            ),
          )
          .join("; "),
      });
      // Room for the rules and some sentences beside them, but not for each result named.
      const narrow = { tokens: estimateTokens(rules) + 1_000, bytes: RESULT_BYTES * 4 };
      expect(estimateTokens(named())).toBeGreaterThan(1_000);
      bound.mockReturnValue(narrow);
      const other = await connectLegacyAgent(launch);
      try {
        const given = (await page(other, "check_mind_yourself", { mindId })).given;
        expect(given.how?.endsWith(rules)).toBe(true);
        expect(given.how).toContain(counted);
        expect((given.sentences ?? []).length).toBeGreaterThan(0);
        expect(resultSize(given).tokens).toBeLessThanOrEqual(narrow.tokens);
      } finally {
        await other.close();
      }
    } finally {
      bound.mockRestore();
      await agent.close();
      await core.close();
    }
  }, 300_000);

  // protects=once even counting a check's held results task by task would be too long, a page says only how many results it holds and from how many tasks, which is true; fails_when=the page names or counts them task by task past that length, or the numbers are wrong
  it("says only how many tasks gave the results a check holds once counting them by task is too long", async () => {
    const note = Array.from(
      { length: 600 },
      (_, at) => `Pier ${at + 1} handled ${at * 7 + 3} ships.`,
    );
    const { core, agent, mindId } = await library(note);
    try {
      const held = new Map<string, number>();
      let next = (await page(agent, "check_mind_yourself", { mindId })).given;
      const named = () =>
        [...held.keys()]
          .map((task) =>
            translate("en", "agents.check.holdsOfTask", {
              numbers: numberRuns([1, 3, 5, 7]),
              task,
            }),
          )
          .join("; ");
      const counted = () =>
        [...held]
          .map(([task, count]) =>
            translate("en", "agents.check.holdsCountOfTask.other", { count, task }),
          )
          .join("; ");
      // Four results a page, each task's apart, so every task is one more to name or count.
      while (named().length <= 2_000 || counted().length <= 2_000) {
        const results = [1, 3, 5, 7].map((n) => ({ n, verdict: "not found" }));
        const result = (await page(agent, "report_check", { mindId, task: next.task, results }))
          .given;
        expect(result.marked).toBe(results.length);
        held.set(next.task ?? "", results.length);
        expect((result.sentences ?? []).length).toBeGreaterThan(0);
        next = result;
      }
      const count = [...held.values()].reduce((sum, each) => sum + each, 0);
      expect(next.next).toContain(
        translate("en", "agents.check.holdsOfTasks", { count, tasks: held.size }),
      );
      expect(next.next).not.toContain(" of task ");
      withinBound(next);
    } finally {
      await agent.close();
      await core.close();
    }
  }, 300_000);

  // protects=a run whose report reaches IncarnaMind after the app restarted mid-check lands, and its next page has the rules, not told they are the same as before, as the restarted app gave none; fails_when=the report doesn't land, or its next page comes without the rules or says they are the same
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
      expect(next.how).not.toContain(REPEATED);
    } finally {
      await resumed.close();
      await restarted.close();
    }
  }, 120_000);

  // protects=a sentence too long beside the rules but not on a page of its own is given, first or after another, on the page just after the rules came alone, the one page that says they were given in place of them, and a report with no room for the rules beside it says to call for the next sentence rather than carry them alone; one too long for a page of its own is marked too long either way; fails_when=a sentence is marked too long because its page held the rules or followed a report, the rules come with no sentence and no word to call again, or the page after them comes without the line that they were given
  it("splits a Note the same way whether a sentence's page holds the rules", async () => {
    const big = `The quay log for the winter ${"lists every berth and crane hour by day ".repeat(450)}in full`;
    const huge = `The quay log for the year ${"lists every berth and crane hour by day ".repeat(900)}in full`;
    const nextOnCall = translate("en", "agents.check.nextOnCall", { call: "check_mind_yourself" });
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
        for (let calls = 0; calls < 8; calls += 1) {
          withinBound(next);
          said.push(next.more ?? "", next.how ?? "", next.next ?? "");
          for (const sentence of next.sentences ?? []) given.push(sentence.text);
          if ((next.sentences ?? []).length > 0) {
            next = (await report(agent, mindId, next)).given;
          } else if (next.more?.includes("too long to come with")) {
            expect(next.how).toContain(RULES);
            next = (await page(agent, "check_mind_yourself", { mindId, task: next.task })).given;
            expect(next.how?.endsWith(RULES_GIVEN)).toBe(true);
            expect(next.how).not.toContain(RULES);
          } else if (next.next?.includes(nextOnCall)) {
            expect(next.how).toBeUndefined();
            next = (await page(agent, "check_mind_yourself", { mindId })).given;
          } else {
            break;
          }
        }
        // A report's result has no room for the rules beside it: it says to call for the next.
        expect(said.some((each) => each.includes(nextOnCall))).toBe(sentences[0] !== big);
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

describe("a check started in IncarnaMind gives each run its rules with every draw (#3948)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 120_000);

  const LOG = Array.from(
    { length: 120 },
    (_, at) =>
      `Station ${at + 1} logged ${at + 11} high tides in March, ${"with the gauge read at dawn and dusk on the north quay ".repeat(6)}by the keeper.`,
  );
  const LINES = LOG.slice(0, 15);

  // protects=a run's later draws, in its reports' results, carry the rules again, first saying they are the same as before; fails_when=a later draw comes without the rules or without that line, or the first draw says they are the same
  it("gives the rules on every later draw, saying they are the same", async () => {
    const draws: (string | undefined)[] = [];
    const run = pagedRulesRunner(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      let next = (await page(agent, "check_mind_yourself", { mindId })).given;
      draws.push(next.how);
      while ((next.sentences ?? []).length > 0 && next.task) {
        next = (await report(agent, mindId, next)).given;
        withinBound(next);
        if ((next.sentences ?? []).length > 0) draws.push(next.how);
      }
      return { kind: "finished", reply: "" };
    });
    const { core, mindId, ended } = await written(run.adapter, LINES, {
      log: LOG,
      program: "codex",
    });
    try {
      await core.checkWithOwnAi(mindId);
      await ended();
      expect(run.runs).toHaveLength(1);
      expect(draws.length).toBeGreaterThan(2);
      const [first, ...later] = draws;
      expect(first).toContain(RULES);
      expect(first).not.toContain(REPEATED);
      for (const how of later) {
        expect(how?.startsWith(`${REPEATED}\n`)).toBe(true);
        expect(how).toContain(RULES);
      }
    } finally {
      await core.close();
    }
  }, 180_000);

  // protects=in a check on the User's own AI, a report's result that hands on the next part leads its next with what this run holds, by the numbers of the task that gave each, that it gave them out in results the AI's program may have cleared from view, that they stand, and which of the check's sentences the part holds; a call mid-run leads its page with the same; fails_when=such a result has only the old next, or names other numbers, tasks or total, or the run's first draw carries facts
  it("leads a run's report result that hands on a part with what the run holds", async () => {
    const record = checkRecord();
    const facts: { given: Page; expected: string }[] = [];
    let first: Page | undefined;
    const run = runner(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      let next = (await page(agent, "check_mind_yourself", { mindId })).given;
      first = next;
      record.gave(next);
      for (let reports = 0; (next.sentences ?? []).length > 0 && next.task; reports += 1) {
        const reported = next;
        next = (await report(agent, mindId, reported)).given;
        record.landed(reported);
        if (reports === 0 && (next.sentences ?? []).length > 0) {
          next = (await page(agent, "check_mind_yourself", { mindId })).given;
          record.gave(next);
          facts.push({
            given: next,
            expected: `${record.stand()} ${nextLine(next, LINES.length)}\n`,
          });
          continue;
        }
        record.gave(next);
        if ((next.sentences ?? []).length > 0) {
          facts.push({
            given: next,
            expected: `${record.stand()} ${nextLine(next, LINES.length)}\n`,
          });
        }
      }
      return { kind: "finished", reply: "" };
    });
    const { core, mindId, ended } = await written(run.adapter, LINES, { log: LOG });
    try {
      await core.checkWithOwnAi(mindId);
      await ended();
      expect(first?.how).not.toContain(HOLDS);
      expect(facts.length).toBeGreaterThanOrEqual(2);
      const [called, ...handed] = facts;
      expect(called?.given.how?.startsWith(called.expected)).toBe(true);
      for (const { given, expected } of handed) {
        expect(`${given.next}\n`.startsWith(expected)).toBe(true);
      }
      const numbers = facts.flatMap(({ given }) => (given.sentences ?? []).map(({ n }) => n));
      expect(Math.min(...numbers)).toBeGreaterThan(1);
    } finally {
      await core.close();
    }
  }, 180_000);

  // protects=what a run holds, as the page a call mid-run is given says, leaves out a sentence the run landed a result for that the User deleted since (#3946); fails_when=that page still counts the deleted sentence as a result the run holds
  it("leaves out of what a run holds a sentence the User deleted after its result landed", async () => {
    let opened: Awaited<ReturnType<typeof written>> | undefined;
    let first: Page | undefined;
    let called: Page | undefined;
    const run = runner(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const drawn = (await page(agent, "check_mind_yourself", { mindId })).given;
      if (first) {
        await report(agent, mindId, drawn);
        return { kind: "finished", reply: "" };
      }
      first = drawn;
      const [gone] = first.sentences ?? [];
      if (!gone || !opened) throw new Error("The run's first part is empty.");
      await report(agent, mindId, first);
      const client = await connectToMind(opened.core, mindId);
      editMind(client, (blocks) =>
        blocks.filter((block) => block.content?.[0]?.text !== gone.text),
      );
      await client.settled();
      called = (await page(agent, "check_mind_yourself", { mindId })).given;
      return { kind: "finished", reply: "" };
    });
    opened = await written(run.adapter, LINES, { log: LOG });
    const { core, mindId, ended } = opened;
    try {
      await core.checkWithOwnAi(mindId);
      await ended();
      const kept = (first?.sentences ?? []).slice(1).map(({ n }) => n);
      expect(kept.length).toBeGreaterThan(1);
      expect(called?.how).toContain(
        translate("en", "agents.check.holds.other", {
          count: kept.length,
          sentences: translate("en", "agents.check.holdsOfTask", {
            numbers: numberRuns(kept),
            task: first?.task ?? "",
          }),
        }),
      );
    } finally {
      await core.close();
    }
  }, 180_000);

  // protects=a run whose Note's scope gains a Document read in part after its first draw is given, on the next page its report hands on, which Documents were read in part and the rules that say a part can't speak for the whole, not said to be the same as before; fails_when=the report's next page has no notRead, or rules without what they say of parts not read, or says they are the same as the ones sent before, which held nothing of them
  it("tells a run of a Document read in part since its rules came, on the page its report hands on", async () => {
    let addLedger: () => Promise<void> = async () => undefined;
    const pages: Page[] = [];
    const run = pagedRulesRunner(async (agent, request) => {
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
      expect(next?.how).not.toContain(REPEATED);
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
          next = (await page(agent, "check_mind_yourself", { mindId, task: next.task })).given;
        } else {
          break;
        }
      }
      return { kind: "finished", reply: "" };
    });
    const { core, mindId, ended, marks } = await written(
      run.adapter,
      [big, "Station 2 logged 12 high tides in March."],
      { log: LOG, program: "codex" },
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
